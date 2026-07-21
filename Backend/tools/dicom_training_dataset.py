from __future__ import annotations

import argparse
import csv
from datetime import datetime
import hashlib
import hmac
import json
import math
import os
from pathlib import Path
import secrets
import shutil
import sys
from typing import Iterable, Sequence

import numpy as np
from PIL import Image, ImageDraw
import pydicom
from pydicom.pixels import apply_modality_lut, apply_voi_lut


SCHEMA_VERSION = "1.0"
KEY_FILENAME = "pseudonym.key"
PUBLIC_INVENTORY_FIELDS = [
    "image_id",
    "patient_id",
    "study_id",
    "series_id",
    "sop_group_id",
    "patient_identity_source",
    "modality",
    "body_part_examined",
    "view_position",
    "rows",
    "columns",
    "samples_per_pixel",
    "photometric_interpretation",
    "bits_allocated",
    "bits_stored",
    "number_of_frames",
    "transfer_syntax",
    "has_pixel_data",
    "is_localizer",
    "eligible_for_export",
    "exclusion_reasons",
]
REVIEW_FIELDS = [
    "image_id",
    "patient_id",
    "review_status",
    "image_quality",
    "pixel_phi_review_status",
    "split_override",
    "clinical_chagas_status",
    "clinical_source",
    "reviewer_id",
    "reviewed_at",
    "notes",
]
ANNOTATION_FIELDS = [
    "annotation_id",
    "image_id",
    "class_name",
    "shape",
    "annotation_status",
    "x_center",
    "y_center",
    "width",
    "height",
    "reviewer_id",
    "reviewed_at",
    "notes",
]
REVIEW_STATUSES = {"unreviewed", "reviewed_negative", "reviewed_positive", "excluded"}
PIXEL_PHI_STATUSES = {"unreviewed", "clear", "contains_phi", "redacted_and_verified"}
CLINICAL_CHAGAS_STATUSES = {
    "not_assessed",
    "not_available",
    "confirmed_clinically",
    "ruled_out_clinically",
    "indeterminate",
}
ANNOTATION_STATUSES = {"draft", "confirmed", "rejected"}
SPLIT_NAMES = ("train", "val", "test")


class DatasetError(ValueError):
    """Raised when an unsafe or inconsistent dataset operation is requested."""


def _text(value: object) -> str:
    return str(value).strip() if value is not None else ""


def _is_relative_to(path: Path, parent: Path) -> bool:
    try:
        path.relative_to(parent)
        return True
    except ValueError:
        return False


def _validate_directories(input_dir: Path, output_dir: Path, private_dir: Path) -> None:
    source = input_dir.resolve()
    public = output_dir.resolve()
    private = private_dir.resolve()
    if not source.is_dir():
        raise DatasetError(f"El directorio DICOM no existe: {source}")
    if public == source or private == source:
        raise DatasetError("Los directorios de salida no pueden ser el directorio DICOM.")
    if public == private or _is_relative_to(private, public):
        raise DatasetError("El directorio privado debe estar separado del directorio publico.")
    if _is_relative_to(public, source) or _is_relative_to(private, source):
        raise DatasetError("Las salidas no pueden estar dentro del directorio DICOM de entrada.")


def _load_or_create_key(private_dir: Path) -> bytes:
    private_dir.mkdir(parents=True, exist_ok=True)
    key_path = private_dir / KEY_FILENAME
    if key_path.exists():
        key = key_path.read_bytes()
        if len(key) < 32:
            raise DatasetError(f"La clave privada es invalida: {key_path}")
        return key
    key = secrets.token_bytes(32)
    key_path.write_bytes(key)
    try:
        os.chmod(key_path, 0o600)
    except OSError:
        pass
    return key


def _pseudonym(key: bytes, namespace: str, value: str, length: int = 24) -> str:
    digest = hmac.new(key, f"{namespace}\0{value}".encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{namespace}_{digest[:length]}"


def _bool_text(value: bool) -> str:
    return "true" if value else "false"


def _as_bool(value: object) -> bool:
    return _text(value).lower() in {"1", "true", "yes", "si", "sí"}


def _as_int(value: object, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _iso_datetime(value: str) -> bool:
    raw = value.strip()
    if not raw:
        return False
    try:
        datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return True
    except ValueError:
        return False


def _discover_dicom_files(input_dir: Path) -> list[Path]:
    candidates = [path for path in input_dir.rglob("*") if path.is_file() and path.suffix.lower() == ".dcm"]
    return sorted(candidates, key=lambda path: str(path.relative_to(input_dir)).casefold())


def _is_localizer(dataset: pydicom.dataset.Dataset) -> bool:
    values: list[str] = []
    image_type = dataset.get("ImageType", [])
    if isinstance(image_type, (list, tuple, pydicom.multival.MultiValue)):
        values.extend(_text(item).upper() for item in image_type)
    else:
        values.append(_text(image_type).upper())
    values.extend(
        _text(dataset.get(tag)).upper()
        for tag in ("SeriesDescription", "StudyDescription", "ProtocolName")
    )
    joined = " ".join(values)
    return any(token in joined for token in ("LOCALIZER", "SCOUT", "TOPOGRAM", "SURVIEW"))


def _inventory_record(
    path: Path,
    input_dir: Path,
    key: bytes,
    allowed_modalities: set[str],
    include_localizers: bool,
) -> tuple[dict[str, object], dict[str, str]]:
    dataset = pydicom.dcmread(path, defer_size=1024, force=False)
    relative = str(path.relative_to(input_dir))
    sop_uid = _text(dataset.get("SOPInstanceUID")) or f"missing:{relative}"
    study_uid = _text(dataset.get("StudyInstanceUID")) or f"missing:{relative}"
    series_uid = _text(dataset.get("SeriesInstanceUID")) or f"missing:{relative}"
    raw_patient_id = _text(dataset.get("PatientID"))
    patient_identity_source = "patient_id" if raw_patient_id else "study_uid_fallback"
    patient_identity = raw_patient_id or study_uid
    image_id = _pseudonym(key, "img", f"{sop_uid}|{relative}")
    modality = _text(dataset.get("Modality")).upper()
    frames = max(1, _as_int(dataset.get("NumberOfFrames"), 1))
    samples = max(0, _as_int(dataset.get("SamplesPerPixel"), 0))
    has_pixel_data = "PixelData" in dataset or "FloatPixelData" in dataset or "DoubleFloatPixelData" in dataset
    localizer = _is_localizer(dataset)
    reasons: list[str] = []
    if not has_pixel_data:
        reasons.append("missing_pixel_data")
    if modality not in allowed_modalities:
        reasons.append("unsupported_modality")
    if localizer and not include_localizers:
        reasons.append("localizer_excluded")
    if frames != 1:
        reasons.append("multiframe_not_supported")
    if samples not in {0, 1}:
        reasons.append("non_monochrome_samples")

    transfer_syntax = _text(getattr(getattr(dataset, "file_meta", None), "TransferSyntaxUID", ""))
    public: dict[str, object] = {
        "image_id": image_id,
        "patient_id": _pseudonym(key, "pat", patient_identity),
        "study_id": _pseudonym(key, "std", study_uid),
        "series_id": _pseudonym(key, "ser", series_uid),
        "sop_group_id": _pseudonym(key, "sop", sop_uid),
        "patient_identity_source": patient_identity_source,
        "modality": modality,
        "body_part_examined": _text(dataset.get("BodyPartExamined")).upper(),
        "view_position": _text(dataset.get("ViewPosition")).upper(),
        "rows": _as_int(dataset.get("Rows")),
        "columns": _as_int(dataset.get("Columns")),
        "samples_per_pixel": samples,
        "photometric_interpretation": _text(dataset.get("PhotometricInterpretation")).upper(),
        "bits_allocated": _as_int(dataset.get("BitsAllocated")),
        "bits_stored": _as_int(dataset.get("BitsStored")),
        "number_of_frames": frames,
        "transfer_syntax": transfer_syntax,
        "has_pixel_data": has_pixel_data,
        "is_localizer": localizer,
        "eligible_for_export": not reasons,
        "exclusion_reasons": reasons,
    }
    private = {
        "image_id": image_id,
        "source_path": str(path.resolve()),
        "source_relative_path": relative,
        "patient_id_raw": raw_patient_id,
        "sop_instance_uid": sop_uid,
        "study_instance_uid": study_uid,
        "series_instance_uid": series_uid,
    }
    return public, private


def _write_csv(path: Path, fieldnames: Sequence[str], rows: Iterable[dict[str, object]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            writer.writerow(row)


def _public_csv_row(record: dict[str, object]) -> dict[str, object]:
    row = dict(record)
    for key in ("has_pixel_data", "is_localizer", "eligible_for_export"):
        row[key] = _bool_text(bool(row[key]))
    row["exclusion_reasons"] = "|".join(str(value) for value in row["exclusion_reasons"])
    return row


def inventory_dataset(
    input_dir: Path,
    output_dir: Path,
    private_dir: Path,
    *,
    modalities: Sequence[str] = ("CR", "DX"),
    include_localizers: bool = False,
) -> list[dict[str, object]]:
    _validate_directories(input_dir, output_dir, private_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    key = _load_or_create_key(private_dir)
    allowed = {value.strip().upper() for value in modalities if value.strip()}
    if not allowed:
        raise DatasetError("Debe indicar al menos una modalidad permitida.")

    public_records: list[dict[str, object]] = []
    private_records: list[dict[str, str]] = []
    private_errors: list[dict[str, str]] = []
    for path in _discover_dicom_files(input_dir):
        try:
            public, private = _inventory_record(path, input_dir, key, allowed, include_localizers)
        except Exception as exc:  # Keep paths and parser details private.
            private_errors.append({"source_path": str(path.resolve()), "error": str(exc)})
            continue
        public_records.append(public)
        private_records.append(private)

    _write_csv(output_dir / "inventory.csv", PUBLIC_INVENTORY_FIELDS, (_public_csv_row(row) for row in public_records))
    with (output_dir / "manifest.jsonl").open("w", encoding="utf-8") as stream:
        for record in public_records:
            stream.write(json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n")
    _write_csv(
        private_dir / "id_map.csv",
        [
            "image_id",
            "source_path",
            "source_relative_path",
            "patient_id_raw",
            "sop_instance_uid",
            "study_instance_uid",
            "series_instance_uid",
        ],
        private_records,
    )
    _write_csv(private_dir / "inventory_errors.csv", ["source_path", "error"], private_errors)
    summary = {
        "schema_version": SCHEMA_VERSION,
        "dicom_files_discovered": len(public_records) + len(private_errors),
        "dicom_files_inventory": len(public_records),
        "read_errors": len(private_errors),
        "eligible_for_export": sum(bool(row["eligible_for_export"]) for row in public_records),
        "requires_pixel_phi_review": len(public_records),
    }
    (output_dir / "inventory_summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return public_records


def _read_csv(path: Path) -> list[dict[str, str]]:
    if not path.is_file():
        raise DatasetError(f"No existe el archivo requerido: {path}")
    with path.open("r", newline="", encoding="utf-8-sig") as stream:
        return [dict(row) for row in csv.DictReader(stream)]


def init_templates(inventory_path: Path, output_dir: Path, *, overwrite: bool = False) -> None:
    records = _read_csv(inventory_path)
    output_dir.mkdir(parents=True, exist_ok=True)
    targets = [
        output_dir / "image_review.csv",
        output_dir / "annotations.csv",
        output_dir / "classes.json",
    ]
    existing = [path for path in targets if path.exists()]
    if existing and not overwrite:
        names = ", ".join(path.name for path in existing)
        raise DatasetError(
            f"Las plantillas ya existen ({names}); no se sobrescribieron. "
            "Use --overwrite solo despues de respaldar la revision experta."
        )
    review_rows = [
        {
            "image_id": row.get("image_id", ""),
            "patient_id": row.get("patient_id", ""),
            "review_status": "unreviewed",
            "image_quality": "",
            "pixel_phi_review_status": "unreviewed",
            "split_override": "",
            "clinical_chagas_status": "not_assessed",
            "clinical_source": "",
            "reviewer_id": "",
            "reviewed_at": "",
            "notes": "",
        }
        for row in records
    ]
    _write_csv(output_dir / "image_review.csv", REVIEW_FIELDS, review_rows)
    _write_csv(output_dir / "annotations.csv", ANNOTATION_FIELDS, [])
    classes = {
        "schema_version": SCHEMA_VERSION,
        "taxonomy_status": "requires_clinical_definition",
        "classes": [
            {
                "id": 1,
                "name": "termino_aereo_por_confirmar",
                "display_name": "Termino aereo por confirmar",
                "enabled": True,
                "clinically_defined": False,
                "description": "Confirmar si significa bulla pulmonar, volvulo u otro hallazgo.",
            },
            {
                "id": 2,
                "name": "silueta_cardiaca_aumentada",
                "display_name": "Silueta cardiaca aumentada",
                "enabled": True,
                "clinically_defined": True,
                "description": "Hallazgo radiografico; no diagnostica etiologia chagasica.",
            },
        ],
    }
    (output_dir / "classes.json").write_text(
        json.dumps(classes, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def normalize_dicom_pixels(dataset: pydicom.dataset.Dataset) -> np.ndarray:
    """Return a deterministic 8-bit representation without modifying the DICOM."""
    pixels = np.asarray(dataset.pixel_array)
    if pixels.ndim == 3 and pixels.shape[0] == 1:
        pixels = pixels[0]
    if pixels.ndim != 2:
        raise DatasetError(f"Solo se admiten imagenes monoframe monocromas; shape={pixels.shape}")
    values = np.asarray(apply_modality_lut(pixels, dataset), dtype=np.float64)
    if "VOILUTSequence" in dataset or ("WindowCenter" in dataset and "WindowWidth" in dataset):
        try:
            values = np.asarray(apply_voi_lut(values, dataset), dtype=np.float64)
        except (IndexError, TypeError, ValueError):
            pass
    finite = values[np.isfinite(values)]
    if finite.size == 0:
        raise DatasetError("La imagen no contiene valores de pixel finitos.")
    low = float(np.percentile(finite, 0.5))
    high = float(np.percentile(finite, 99.5))
    if high <= low:
        low = float(finite.min())
        high = float(finite.max())
    if high <= low:
        normalized = np.zeros(values.shape, dtype=np.uint8)
    else:
        scaled = np.clip((values - low) / (high - low), 0.0, 1.0)
        normalized = np.rint(scaled * 255.0).astype(np.uint8)
    if _text(dataset.get("PhotometricInterpretation")).upper() == "MONOCHROME1":
        normalized = np.subtract(255, normalized, dtype=np.uint8)
    return normalized


def _load_classes(path: Path) -> tuple[list[dict[str, object]], list[str]]:
    try:
        payload = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError) as exc:
        raise DatasetError(f"No se pudo leer la taxonomia {path}: {exc}") from exc
    raw_classes = payload if isinstance(payload, list) else payload.get("classes", [])
    if not isinstance(raw_classes, list) or not raw_classes:
        raise DatasetError("classes.json no contiene una lista de clases.")
    errors: list[str] = []
    classes: list[dict[str, object]] = []
    ids: set[int] = set()
    names: set[str] = set()
    for index, raw in enumerate(raw_classes, start=1):
        if not isinstance(raw, dict):
            errors.append(f"Clase {index}: debe ser un objeto JSON.")
            continue
        class_id = _as_int(raw.get("id"), -1)
        name = _text(raw.get("name"))
        if class_id <= 0 or class_id in ids:
            errors.append(f"Clase {index}: id invalido o duplicado.")
        if not name or name in names:
            errors.append(f"Clase {index}: name vacio o duplicado.")
        ids.add(class_id)
        names.add(name)
        classes.append(
            {
                **raw,
                "id": class_id,
                "name": name,
                "enabled": bool(raw.get("enabled", True)),
                "clinically_defined": bool(raw.get("clinically_defined", False)),
            }
        )
    classes.sort(key=lambda item: int(item["id"]))
    return classes, errors


def _finite_coordinate(row: dict[str, str], field: str, label: str, errors: list[str]) -> float | None:
    try:
        value = float(row.get(field, ""))
    except (TypeError, ValueError):
        errors.append(f"{label}: {field} debe ser numerico.")
        return None
    if not math.isfinite(value):
        errors.append(f"{label}: {field} debe ser finito.")
        return None
    return value


def validate_dataset_files(
    inventory_path: Path,
    reviews_path: Path,
    annotations_path: Path,
    classes_path: Path,
    *,
    require_complete_review: bool = False,
) -> tuple[list[str], list[str]]:
    inventory = _read_csv(inventory_path)
    reviews = _read_csv(reviews_path)
    annotations = _read_csv(annotations_path)
    classes, errors = _load_classes(classes_path)
    warnings: list[str] = []
    inventory_by_id = {row.get("image_id", ""): row for row in inventory if row.get("image_id")}
    class_by_name = {str(item["name"]): item for item in classes}
    for item in classes:
        if item["enabled"] and not item["clinically_defined"]:
            errors.append(f"La clase '{item['name']}' sigue sin definicion clinica confirmada.")

    reviews_by_id: dict[str, dict[str, str]] = {}
    for row_number, row in enumerate(reviews, start=2):
        label = f"image_review.csv fila {row_number}"
        image_id = row.get("image_id", "").strip()
        if image_id not in inventory_by_id:
            errors.append(f"{label}: image_id desconocido '{image_id}'.")
            continue
        if image_id in reviews_by_id:
            errors.append(f"{label}: image_id duplicado '{image_id}'.")
            continue
        reviews_by_id[image_id] = row
        expected_patient = inventory_by_id[image_id].get("patient_id", "")
        if row.get("patient_id", "").strip() != expected_patient:
            errors.append(f"{label}: patient_id no coincide con el inventario.")
        status = row.get("review_status", "").strip()
        if status not in REVIEW_STATUSES:
            errors.append(f"{label}: review_status invalido '{status}'.")
        phi_status = row.get("pixel_phi_review_status", "").strip()
        if phi_status not in PIXEL_PHI_STATUSES:
            errors.append(f"{label}: pixel_phi_review_status invalido '{phi_status}'.")
        split_override = row.get("split_override", "").strip()
        if split_override and split_override not in SPLIT_NAMES:
            errors.append(f"{label}: split_override invalido '{split_override}'.")
        clinical_status = row.get("clinical_chagas_status", "").strip()
        if clinical_status not in CLINICAL_CHAGAS_STATUSES:
            errors.append(f"{label}: clinical_chagas_status invalido '{clinical_status}'.")
        if clinical_status not in {"not_assessed", "not_available", ""} and not row.get("clinical_source", "").strip():
            errors.append(f"{label}: el estado clinico de Chagas requiere clinical_source.")
        if status != "unreviewed":
            if not row.get("reviewer_id", "").strip() or not _iso_datetime(row.get("reviewed_at", "")):
                errors.append(f"{label}: la revision requiere reviewer_id y reviewed_at ISO 8601.")
        if status in {"reviewed_negative", "reviewed_positive"}:
            if phi_status not in {"clear", "redacted_and_verified"}:
                errors.append(f"{label}: no se verifico PHI quemada en pixeles.")
            if not row.get("image_quality", "").strip():
                errors.append(f"{label}: falta image_quality.")
            if not _as_bool(inventory_by_id[image_id].get("eligible_for_export")):
                errors.append(f"{label}: la imagen no es tecnicamente elegible; debe excluirse.")

    if require_complete_review:
        missing = set(inventory_by_id) - set(reviews_by_id)
        if missing:
            errors.append(f"Faltan revisiones para {len(missing)} imagenes del inventario.")
        pending = [row for row in reviews_by_id.values() if row.get("review_status", "").strip() == "unreviewed"]
        if pending:
            errors.append(f"Hay {len(pending)} imagenes sin revision experta.")

    confirmed_by_image: dict[str, int] = {}
    seen_annotation_ids: set[str] = set()
    for row_number, row in enumerate(annotations, start=2):
        label = f"annotations.csv fila {row_number}"
        annotation_id = row.get("annotation_id", "").strip()
        if not annotation_id or annotation_id in seen_annotation_ids:
            errors.append(f"{label}: annotation_id vacio o duplicado.")
        seen_annotation_ids.add(annotation_id)
        image_id = row.get("image_id", "").strip()
        if image_id not in inventory_by_id:
            errors.append(f"{label}: image_id desconocido '{image_id}'.")
        class_name = row.get("class_name", "").strip()
        class_item = class_by_name.get(class_name)
        if not class_item:
            errors.append(f"{label}: clase desconocida '{class_name}'.")
        if row.get("shape", "").strip() != "ellipse":
            errors.append(f"{label}: shape debe ser 'ellipse'.")
        status = row.get("annotation_status", "").strip()
        if status not in ANNOTATION_STATUSES:
            errors.append(f"{label}: annotation_status invalido '{status}'.")
        coords = {field: _finite_coordinate(row, field, label, errors) for field in ("x_center", "y_center", "width", "height")}
        if all(value is not None for value in coords.values()):
            cx = float(coords["x_center"])
            cy = float(coords["y_center"])
            width = float(coords["width"])
            height = float(coords["height"])
            if not 0 <= cx <= 1:
                errors.append(f"{label}: x_center fuera de [0, 1].")
            if not 0 <= cy <= 1:
                errors.append(f"{label}: y_center fuera de [0, 1].")
            if width <= 0 or width > 1:
                errors.append(f"{label}: width debe estar en (0, 1].")
            if height <= 0 or height > 1:
                errors.append(f"{label}: height debe estar en (0, 1].")
            if cx - width / 2 < 0 or cx + width / 2 > 1 or cy - height / 2 < 0 or cy + height / 2 > 1:
                errors.append(f"{label}: la elipse sale de los limites de la imagen.")
        if status == "confirmed":
            if not row.get("reviewer_id", "").strip() or not _iso_datetime(row.get("reviewed_at", "")):
                errors.append(f"{label}: una anotacion confirmada requiere revisor y fecha.")
            if class_item and (not class_item["enabled"] or not class_item["clinically_defined"]):
                errors.append(f"{label}: la clase '{class_name}' no esta clinicamente definida y habilitada.")
            review = reviews_by_id.get(image_id)
            if not review or review.get("review_status", "").strip() != "reviewed_positive":
                errors.append(f"{label}: la imagen no tiene estado experto reviewed_positive.")
            confirmed_by_image[image_id] = confirmed_by_image.get(image_id, 0) + 1

    for image_id, review in reviews_by_id.items():
        status = review.get("review_status", "").strip()
        confirmed = confirmed_by_image.get(image_id, 0)
        if status == "reviewed_positive" and confirmed == 0:
            errors.append(f"La imagen {image_id} es positiva pero no tiene anotaciones confirmadas.")
        if status == "reviewed_negative" and confirmed:
            errors.append(f"La imagen {image_id} es negativa pero tiene anotaciones confirmadas.")
    if not errors and not any(row.get("review_status", "").strip() in {"reviewed_positive", "reviewed_negative"} for row in reviews):
        warnings.append("No hay imagenes revisadas listas para exportar.")
    return errors, warnings


def _read_private_map(private_dir: Path) -> dict[str, Path]:
    rows = _read_csv(private_dir / "id_map.csv")
    return {row["image_id"]: Path(row["source_path"]) for row in rows if row.get("image_id") and row.get("source_path")}


def _confirmed_annotations(path: Path) -> dict[str, list[dict[str, str]]]:
    result: dict[str, list[dict[str, str]]] = {}
    for row in _read_csv(path):
        if row.get("annotation_status", "").strip() == "confirmed":
            result.setdefault(row.get("image_id", "").strip(), []).append(row)
    return result


def _allocate_group_counts(group_count: int, ratios: Sequence[float]) -> list[int]:
    raw = [group_count * ratio for ratio in ratios]
    counts = [int(math.floor(value)) for value in raw]
    remainder = group_count - sum(counts)
    order = sorted(range(3), key=lambda index: (-(raw[index] - counts[index]), index))
    for index in order[:remainder]:
        counts[index] += 1
    nonzero_targets = [index for index, ratio in enumerate(ratios) if ratio > 0]
    if group_count >= len(nonzero_targets):
        for target in nonzero_targets:
            if counts[target] == 0:
                donor = max((index for index in range(3) if counts[index] > 1), key=lambda index: counts[index], default=None)
                if donor is not None:
                    counts[donor] -= 1
                    counts[target] += 1
    return counts


def _make_splits(reviews: list[dict[str, str]], seed: int, ratios: Sequence[float]) -> dict[str, list[str]]:
    groups: dict[str, list[str]] = {}
    overrides: dict[str, str] = {}
    for row in reviews:
        if row.get("review_status", "").strip() not in {"reviewed_positive", "reviewed_negative"}:
            continue
        patient_id = row.get("patient_id", "").strip()
        groups.setdefault(patient_id, []).append(row.get("image_id", "").strip())
        override = row.get("split_override", "").strip()
        if override:
            previous = overrides.setdefault(patient_id, override)
            if previous != override:
                raise DatasetError(f"El paciente {patient_id} tiene split_override contradictorio.")
    splits = {name: [] for name in SPLIT_NAMES}
    remaining: list[str] = []
    for patient_id in groups:
        if patient_id in overrides:
            splits[overrides[patient_id]].extend(sorted(groups[patient_id]))
        else:
            remaining.append(patient_id)
    remaining.sort(key=lambda value: hashlib.sha256(f"{seed}:{value}".encode("utf-8")).hexdigest())
    counts = _allocate_group_counts(len(remaining), ratios)
    offset = 0
    for split_name, count in zip(SPLIT_NAMES, counts):
        for patient_id in remaining[offset : offset + count]:
            splits[split_name].extend(sorted(groups[patient_id]))
        offset += count
    return splits


def _ellipse_polygon(cx: float, cy: float, width: float, height: float, points: int = 32) -> list[float]:
    result: list[float] = []
    for index in range(points):
        angle = 2.0 * math.pi * index / points
        result.extend([cx + width * math.cos(angle) / 2.0, cy + height * math.sin(angle) / 2.0])
    return result


def _safe_remove_generated(output_dir: Path) -> None:
    root = output_dir.resolve()
    for name in ("images", "overlays", "annotations"):
        target = (output_dir / name).resolve()
        if target.parent != root:
            raise DatasetError(f"Destino de limpieza inseguro: {target}")
        if target.exists():
            shutil.rmtree(target)
    for name in ("splits.json", "dataset_manifest.csv"):
        target = (output_dir / name).resolve()
        if target.parent == root and target.exists():
            target.unlink()


def _apply_clahe(image: np.ndarray) -> np.ndarray:
    try:
        import cv2
    except ImportError as exc:
        raise DatasetError("--clahe requiere opencv-python.") from exc
    return cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(image)


def build_dataset(args: argparse.Namespace) -> None:
    input_dir = Path(args.input)
    output_dir = Path(args.output_dir)
    private_dir = Path(args.private_dir)
    if args.overwrite:
        output_dir.mkdir(parents=True, exist_ok=True)
        _safe_remove_generated(output_dir)
    elif any((output_dir / name).exists() for name in ("images", "overlays", "annotations", "splits.json")):
        raise DatasetError("La salida generada ya existe; use --overwrite tras verificar el destino.")

    inventory_dataset(
        input_dir,
        output_dir,
        private_dir,
        modalities=_parse_modalities(args.modalities),
        include_localizers=args.include_localizers,
    )
    errors, warnings = validate_dataset_files(
        output_dir / "inventory.csv",
        Path(args.reviews),
        Path(args.annotations),
        Path(args.classes),
        require_complete_review=True,
    )
    for warning in warnings:
        print(f"ADVERTENCIA: {warning}", file=sys.stderr)
    if errors:
        raise DatasetError("Validacion fallida:\n- " + "\n- ".join(errors))

    classes, _ = _load_classes(Path(args.classes))
    enabled_classes = [item for item in classes if item["enabled"] and item["clinically_defined"]]
    class_by_name = {str(item["name"]): item for item in enabled_classes}
    yolo_index = {str(item["name"]): index for index, item in enumerate(enabled_classes)}
    reviews = _read_csv(Path(args.reviews))
    review_by_id = {row["image_id"]: row for row in reviews}
    annotations_by_id = _confirmed_annotations(Path(args.annotations))
    source_by_id = _read_private_map(private_dir)
    ratios = (float(args.train_ratio), float(args.val_ratio), float(args.test_ratio))
    if any(value < 0 for value in ratios) or not math.isclose(sum(ratios), 1.0, abs_tol=1e-8):
        raise DatasetError("train/val/test deben ser no negativos y sumar 1.")
    splits = _make_splits(reviews, int(args.seed), ratios)
    split_by_image = {image_id: split for split, image_ids in splits.items() for image_id in image_ids}

    clean_dir = output_dir / "images" / "clean"
    overlay_dir = output_dir / "overlays"
    coco_dir = output_dir / "annotations"
    yolo_root = coco_dir / "yolo"
    clean_dir.mkdir(parents=True, exist_ok=True)
    overlay_dir.mkdir(parents=True, exist_ok=True)
    for split in SPLIT_NAMES:
        (yolo_root / "labels" / split).mkdir(parents=True, exist_ok=True)
    clahe_dir = output_dir / "images" / "clahe"
    if args.clahe:
        clahe_dir.mkdir(parents=True, exist_ok=True)

    coco_images: list[dict[str, object]] = []
    coco_annotations: list[dict[str, object]] = []
    dataset_rows: list[dict[str, object]] = []
    coco_image_id = 0
    coco_annotation_id = 0
    for image_id in [value for split in SPLIT_NAMES for value in splits[split]]:
        source = source_by_id.get(image_id)
        if not source or not source.is_file():
            raise DatasetError(f"No se encontro el DICOM privado para {image_id}.")
        dataset = pydicom.dcmread(source, force=False)
        clean = normalize_dicom_pixels(dataset)
        height, width = clean.shape
        clean_path = clean_dir / f"{image_id}.png"
        Image.fromarray(clean, mode="L").save(clean_path)
        if args.clahe:
            Image.fromarray(_apply_clahe(clean), mode="L").save(clahe_dir / f"{image_id}.png")

        split = split_by_image[image_id]
        coco_image_id += 1
        coco_images.append(
            {
                "id": coco_image_id,
                "file_name": f"images/clean/{image_id}.png",
                "width": width,
                "height": height,
                "split": split,
            }
        )
        yolo_lines: list[str] = []
        overlay = Image.fromarray(clean, mode="L").convert("RGB")
        draw = ImageDraw.Draw(overlay)
        line_width = max(2, int(round(min(width, height) * 0.006)))
        for annotation in annotations_by_id.get(image_id, []):
            class_name = annotation["class_name"].strip()
            class_item = class_by_name[class_name]
            cx_n = float(annotation["x_center"])
            cy_n = float(annotation["y_center"])
            width_n = float(annotation["width"])
            height_n = float(annotation["height"])
            x = (cx_n - width_n / 2.0) * width
            y = (cy_n - height_n / 2.0) * height
            box_width = width_n * width
            box_height = height_n * height
            draw.ellipse((x, y, x + box_width, y + box_height), outline=(255, 0, 0), width=line_width)
            coco_annotation_id += 1
            polygon = _ellipse_polygon(cx_n * width, cy_n * height, box_width, box_height)
            coco_annotations.append(
                {
                    "id": coco_annotation_id,
                    "image_id": coco_image_id,
                    "category_id": int(class_item["id"]),
                    "bbox": [x, y, box_width, box_height],
                    "area": math.pi * box_width * box_height / 4.0,
                    "iscrowd": 0,
                    "segmentation": [polygon],
                }
            )
            yolo_lines.append(f"{yolo_index[class_name]} {cx_n:.8f} {cy_n:.8f} {width_n:.8f} {height_n:.8f}")
        label_path = yolo_root / "labels" / split / f"{image_id}.txt"
        label_path.write_text("\n".join(yolo_lines) + ("\n" if yolo_lines else ""), encoding="utf-8")
        if annotations_by_id.get(image_id):
            overlay.save(overlay_dir / f"{image_id}.png")
        dataset_rows.append(
            {
                "image_id": image_id,
                "patient_id": review_by_id[image_id]["patient_id"],
                "split": split,
                "review_status": review_by_id[image_id]["review_status"],
                "width": width,
                "height": height,
                "clean_file": f"images/clean/{image_id}.png",
                "annotation_count": len(annotations_by_id.get(image_id, [])),
            }
        )

    coco = {
        "info": {
            "description": "Expert-reviewed DICOM-derived dataset",
            "schema_version": SCHEMA_VERSION,
            "red_overlays_are_not_training_inputs": True,
        },
        "images": coco_images,
        "annotations": coco_annotations,
        "categories": [
            {"id": int(item["id"]), "name": str(item["name"]), "supercategory": "radiographic_finding"}
            for item in enabled_classes
        ],
    }
    (coco_dir / "instances_coco.json").write_text(
        json.dumps(coco, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    (output_dir / "splits.json").write_text(
        json.dumps(splits, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    _write_csv(
        output_dir / "dataset_manifest.csv",
        ["image_id", "patient_id", "split", "review_status", "width", "height", "clean_file", "annotation_count"],
        dataset_rows,
    )
    for split in SPLIT_NAMES:
        # Ultralytics resolves paths prefixed with './' relative to this list file.
        lines = [f"./../../images/clean/{image_id}.png" for image_id in splits[split]]
        (yolo_root / f"{split}.txt").write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
    yaml_lines = ["path: ../..", "train: annotations/yolo/train.txt", "val: annotations/yolo/val.txt", "test: annotations/yolo/test.txt", "names:"]
    yaml_lines.extend(f"  {index}: {item['name']}" for index, item in enumerate(enabled_classes))
    (yolo_root / "data.yaml").write_text("\n".join(yaml_lines) + "\n", encoding="utf-8")


def _parse_modalities(value: str | Sequence[str]) -> list[str]:
    if isinstance(value, str):
        return [item.strip().upper() for item in value.split(",") if item.strip()]
    return [str(item).strip().upper() for item in value if str(item).strip()]


def _private_default(output_dir: str) -> str:
    path = Path(output_dir)
    return str(path.with_name(path.name + "_private"))


def _add_inventory_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--input", required=True, help="Directorio DICOM de solo lectura.")
    parser.add_argument("--output-dir", required=True, help="Directorio publico/desidentificado.")
    parser.add_argument("--private-dir", help="Directorio privado separado para mapa y clave.")
    parser.add_argument("--modalities", default="CR,DX", help="Modalidades elegibles separadas por coma.")
    parser.add_argument("--include-localizers", action="store_true", help="Permitir scouts/localizers (excluidos por defecto).")


def _add_build_arguments(parser: argparse.ArgumentParser) -> None:
    _add_inventory_arguments(parser)
    parser.add_argument("--reviews", required=True)
    parser.add_argument("--annotations", required=True)
    parser.add_argument("--classes", required=True)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--train-ratio", type=float, default=0.70)
    parser.add_argument("--val-ratio", type=float, default=0.15)
    parser.add_argument("--test-ratio", type=float, default=0.15)
    parser.add_argument("--clahe", action="store_true", help="Crear una variante CLAHE separada.")
    parser.add_argument("--overwrite", action="store_true", help="Reemplazar solo artefactos generados conocidos.")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Preparacion segura de DICOM para anotacion experta.")
    subparsers = parser.add_subparsers(dest="command", required=True)
    inventory_parser = subparsers.add_parser("inventory", help="Crear inventario seudonimizado.")
    _add_inventory_arguments(inventory_parser)
    templates_parser = subparsers.add_parser("init-templates", help="Crear plantillas de revision y clases.")
    templates_parser.add_argument("--inventory", required=True)
    templates_parser.add_argument("--output-dir", required=True)
    templates_parser.add_argument(
        "--overwrite",
        action="store_true",
        help="Sobrescribir plantillas existentes despues de respaldar la revision.",
    )
    for name in ("validate", "validate-annotations"):
        validate_parser = subparsers.add_parser(name, help="Validar revision experta y geometria.")
        validate_parser.add_argument("--inventory", required=True)
        validate_parser.add_argument("--reviews", required=True)
        validate_parser.add_argument("--annotations", required=True)
        validate_parser.add_argument("--classes", required=True)
    build_parser_command = subparsers.add_parser("build", help="Generar PNG, overlays QC, COCO, YOLO y splits.")
    _add_build_arguments(build_parser_command)
    export_parser = subparsers.add_parser("export-images", help="Alias del flujo build.")
    _add_build_arguments(export_parser)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == "inventory":
            if not args.private_dir:
                args.private_dir = _private_default(args.output_dir)
            records = inventory_dataset(
                Path(args.input),
                Path(args.output_dir),
                Path(args.private_dir),
                modalities=_parse_modalities(args.modalities),
                include_localizers=args.include_localizers,
            )
            print(f"Inventario creado: {len(records)} DICOM. Originales sin modificar.")
        elif args.command == "init-templates":
            init_templates(Path(args.inventory), Path(args.output_dir), overwrite=args.overwrite)
            print("Plantillas creadas. Permanecen bloqueadas hasta revision y definicion clinica.")
        elif args.command in {"validate", "validate-annotations"}:
            errors, warnings = validate_dataset_files(
                Path(args.inventory),
                Path(args.reviews),
                Path(args.annotations),
                Path(args.classes),
            )
            for warning in warnings:
                print(f"ADVERTENCIA: {warning}", file=sys.stderr)
            if errors:
                raise DatasetError("Validacion fallida:\n- " + "\n- ".join(errors))
            print("Validacion correcta.")
        elif args.command in {"build", "export-images"}:
            if not args.private_dir:
                args.private_dir = _private_default(args.output_dir)
            build_dataset(args)
            print("Dataset exportado. Los circulos rojos estan solo en overlays/.")
        return 0
    except DatasetError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
