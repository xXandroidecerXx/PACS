import csv
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image
import pydicom
from pydicom.dataset import Dataset, FileDataset
from pydicom.uid import (
    DigitalXRayImageStorageForPresentation,
    ExplicitVRLittleEndian,
    generate_uid,
)


BACKEND_DIR = Path(__file__).resolve().parents[1]
SCRIPT_PATH = BACKEND_DIR / "tools" / "dicom_training_dataset.py"


def load_tool_module():
    spec = importlib.util.spec_from_file_location(
        "dicom_training_dataset", SCRIPT_PATH
    )
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def synthetic_dicom(
    path,
    *,
    patient_id,
    pixels=None,
    photometric="MONOCHROME2",
    patient_name="CONFIDENTIAL^PERSON",
    birth_date="19760304",
    accession="SECRET-ACC-7788",
):
    """Create a small, uncompressed DICOM whose PHI can be searched in outputs."""
    if pixels is None:
        pixels = np.arange(32 * 32, dtype=np.uint16).reshape(32, 32)
    pixels = np.asarray(pixels, dtype=np.uint16)

    file_meta = Dataset()
    file_meta.MediaStorageSOPClassUID = DigitalXRayImageStorageForPresentation
    file_meta.MediaStorageSOPInstanceUID = generate_uid()
    file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
    file_meta.ImplementationClassUID = generate_uid()

    dataset = FileDataset(str(path), {}, file_meta=file_meta, preamble=b"\0" * 128)
    dataset.SOPClassUID = file_meta.MediaStorageSOPClassUID
    dataset.SOPInstanceUID = file_meta.MediaStorageSOPInstanceUID
    dataset.StudyInstanceUID = generate_uid()
    dataset.SeriesInstanceUID = generate_uid()
    dataset.PatientID = patient_id
    dataset.PatientName = patient_name
    dataset.PatientBirthDate = birth_date
    dataset.AccessionNumber = accession
    dataset.InstitutionName = "PRIVATE HOSPITAL NAME"
    dataset.ReferringPhysicianName = "SECRET^DOCTOR"
    dataset.Modality = "DX"
    dataset.ViewPosition = "PA"
    dataset.ImageType = ["ORIGINAL", "PRIMARY"]
    dataset.Rows, dataset.Columns = pixels.shape
    dataset.SamplesPerPixel = 1
    dataset.PhotometricInterpretation = photometric
    dataset.BitsAllocated = 16
    dataset.BitsStored = 16
    dataset.HighBit = 15
    dataset.PixelRepresentation = 0
    dataset.RescaleSlope = 1
    dataset.RescaleIntercept = 0
    dataset.PixelData = pixels.astype("<u2", copy=False).tobytes()
    dataset.save_as(path, enforce_file_format=True)
    return dataset


class DicomTrainingDatasetTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not SCRIPT_PATH.is_file():
            raise AssertionError(f"No existe el CLI esperado: {SCRIPT_PATH}")
        cls.tool = load_tool_module()

    def setUp(self):
        self.temp_dir = Path(tempfile.mkdtemp(prefix="dicom-training-test-"))
        self.input_dir = self.temp_dir / "dicom_input"
        self.public_dir = self.temp_dir / "public_dataset"
        self.private_dir = self.temp_dir / "private_mapping"
        self.input_dir.mkdir()

    def tearDown(self):
        shutil.rmtree(self.temp_dir)

    def run_cli(self, *arguments, expect_success=True):
        env = os.environ.copy()
        env["PYTHONUTF8"] = "1"
        completed = subprocess.run(
            [sys.executable, str(SCRIPT_PATH), *map(str, arguments)],
            cwd=str(BACKEND_DIR),
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        if expect_success and completed.returncode != 0:
            self.fail(
                "El CLI terminó con error.\n"
                f"comando: {completed.args}\n"
                f"stdout:\n{completed.stdout}\n"
                f"stderr:\n{completed.stderr}"
            )
        return completed

    def inventory(self):
        self.run_cli(
            "inventory",
            "--input",
            self.input_dir,
            "--output-dir",
            self.public_dir,
            "--private-dir",
            self.private_dir,
        )
        manifest_path = self.public_dir / "manifest.jsonl"
        self.assertTrue(manifest_path.is_file())
        return [
            json.loads(line)
            for line in manifest_path.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]

    def init_templates(self):
        self.run_cli(
            "init-templates",
            "--inventory",
            self.public_dir / "inventory.csv",
            "--output-dir",
            self.public_dir,
        )
        generated_path = self.public_dir / "classes.json"
        payload = json.loads(generated_path.read_text(encoding="utf-8"))
        classes = payload if isinstance(payload, list) else payload["classes"]
        classes.sort(key=lambda item: int(item["id"]))
        self.assertEqual(
            [(item["id"], item["name"]) for item in classes],
            [(1, "neumotorax"), (2, "silueta_cardiaca_aumentada")],
        )
        self.assertTrue(all(item["enabled"] for item in classes))
        self.assertTrue(all(item["clinically_defined"] for item in classes))
        self.export_class_names = [
            item["name"] for item in classes if item.get("enabled", True)
        ]
        self.classes_path = self.temp_dir / "defined_test_classes.json"
        self.classes_path.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    @staticmethod
    def image_id(record):
        return record.get("image_id") or record.get("id")

    @staticmethod
    def patient_id(record):
        return record.get("patient_id") or record.get("patient_key")

    def write_reviews(self, records, path=None, *, reviewed=True):
        path = path or (self.temp_dir / "expert_reviews.csv")
        fieldnames = [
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
        with path.open("w", newline="", encoding="utf-8") as stream:
            writer = csv.DictWriter(stream, fieldnames=fieldnames)
            writer.writeheader()
            for record in records:
                writer.writerow(
                    {
                        "image_id": self.image_id(record),
                        "patient_id": self.patient_id(record),
                        "review_status": (
                            "reviewed_positive" if reviewed else "unreviewed"
                        ),
                        "image_quality": "diagnostic",
                        "pixel_phi_review_status": "clear",
                        "split_override": "",
                        "clinical_chagas_status": "not_assessed",
                        "clinical_source": "",
                        "reviewer_id": "radiologist-001" if reviewed else "",
                        "reviewed_at": (
                            "2026-07-21T12:00:00Z" if reviewed else ""
                        ),
                        "notes": "synthetic test image",
                    }
                )
        return path

    def write_annotations(
        self,
        records,
        path=None,
        *,
        x_center=0.5,
        annotation_status="confirmed",
        with_expert=True,
    ):
        path = path or (self.temp_dir / "expert_annotations.csv")
        fieldnames = [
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
        with path.open("w", newline="", encoding="utf-8") as stream:
            writer = csv.DictWriter(stream, fieldnames=fieldnames)
            writer.writeheader()
            for index, record in enumerate(records):
                writer.writerow(
                    {
                        "annotation_id": f"annotation-{index:04d}",
                        "image_id": self.image_id(record),
                        "class_name": self.export_class_names[
                            index % len(self.export_class_names)
                        ],
                        "shape": "ellipse",
                        "annotation_status": annotation_status,
                        "x_center": x_center,
                        "y_center": 0.5,
                        "width": 0.5,
                        "height": 0.5,
                        "reviewer_id": "radiologist-001" if with_expert else "",
                        "reviewed_at": (
                            "2026-07-21T12:00:00Z" if with_expert else ""
                        ),
                        "notes": "synthetic test annotation",
                    }
                )
        return path

    def build_reviewed_dataset(self, records, *, ratios=(0.7, 0.15, 0.15)):
        reviews = self.write_reviews(records)
        annotations = self.write_annotations(records)
        self.run_cli(
            "build",
            "--input",
            self.input_dir,
            "--output-dir",
            self.public_dir,
            "--private-dir",
            self.private_dir,
            "--reviews",
            reviews,
            "--annotations",
            annotations,
            "--classes",
            self.classes_path,
            "--seed",
            "17",
            "--train-ratio",
            ratios[0],
            "--val-ratio",
            ratios[1],
            "--test-ratio",
            ratios[2],
            "--overwrite",
        )
        return reviews, annotations

    def test_public_inventory_manifest_does_not_expose_phi(self):
        source = self.input_dir / "safe-file-name.dcm"
        dataset = synthetic_dicom(
            source,
            patient_id="SECRET-PATIENT-12345",
            patient_name="PRIVATE^ALICIA",
            birth_date="19651231",
            accession="PRIV-ACC-999",
        )

        records = self.inventory()

        self.assertEqual(len(records), 1)
        manifest_text = "\n".join(
            (
                (self.public_dir / "manifest.jsonl").read_text(encoding="utf-8"),
                (self.public_dir / "inventory.csv").read_text(encoding="utf-8"),
            )
        )
        forbidden_values = {
            "SECRET-PATIENT-12345",
            "PRIVATE^ALICIA",
            "PRIVATE ALICIA",
            "19651231",
            "PRIV-ACC-999",
            "PRIVATE HOSPITAL NAME",
            "SECRET^DOCTOR",
            str(dataset.SOPInstanceUID),
            str(dataset.StudyInstanceUID),
            str(dataset.SeriesInstanceUID),
            str(source.resolve()),
        }
        for value in forbidden_values:
            with self.subTest(value=value):
                self.assertNotIn(value, manifest_text)

        record = records[0]
        self.assertTrue(self.image_id(record))
        self.assertTrue(self.patient_id(record))
        self.assertNotEqual(self.patient_id(record), dataset.PatientID)
        forbidden_keys = {
            "patient_name",
            "patient_birth_date",
            "accession_number",
            "institution_name",
            "referring_physician_name",
            "source_path",
            "original_path",
            "sop_instance_uid",
            "study_instance_uid",
            "series_instance_uid",
        }
        self.assertTrue(forbidden_keys.isdisjoint(record))

    def test_init_templates_does_not_overwrite_human_work_by_default(self):
        synthetic_dicom(self.input_dir / "image.dcm", patient_id="PATIENT-A")
        self.inventory()
        self.run_cli(
            "init-templates",
            "--inventory",
            self.public_dir / "inventory.csv",
            "--output-dir",
            self.public_dir,
        )
        annotations_path = self.public_dir / "annotations.csv"
        protected_content = annotations_path.read_text(encoding="utf-8") + "# reviewed\n"
        annotations_path.write_text(protected_content, encoding="utf-8")

        result = self.run_cli(
            "init-templates",
            "--inventory",
            self.public_dir / "inventory.csv",
            "--output-dir",
            self.public_dir,
            expect_success=False,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(annotations_path.read_text(encoding="utf-8"), protected_content)

    def test_normalizes_monochrome1_and_monochrome2_to_same_polarity(self):
        pixels = np.array([[0, 1000], [2000, 3000]], dtype=np.uint16)
        mono2 = synthetic_dicom(
            self.input_dir / "mono2.dcm",
            patient_id="P-MONO2",
            pixels=pixels,
            photometric="MONOCHROME2",
        )
        mono1 = synthetic_dicom(
            self.input_dir / "mono1.dcm",
            patient_id="P-MONO1",
            pixels=pixels,
            photometric="MONOCHROME1",
        )

        normalized2 = self.tool.normalize_dicom_pixels(mono2)
        normalized1 = self.tool.normalize_dicom_pixels(mono1)

        self.assertEqual(normalized2.dtype, np.uint8)
        self.assertEqual(normalized1.dtype, np.uint8)
        self.assertEqual(normalized2.shape, pixels.shape)
        self.assertEqual(normalized1.shape, pixels.shape)
        self.assertEqual(int(normalized2.min()), 0)
        self.assertEqual(int(normalized2.max()), 255)
        self.assertLess(normalized2[0, 0], normalized2[-1, -1])
        self.assertGreater(normalized1[0, 0], normalized1[-1, -1])
        np.testing.assert_array_equal(normalized1, 255 - normalized2)

    def test_validation_rejects_out_of_bounds_coordinates(self):
        synthetic_dicom(self.input_dir / "image.dcm", patient_id="PATIENT-A")
        records = self.inventory()
        self.init_templates()
        reviews = self.write_reviews(records)
        annotations = self.write_annotations(records, x_center=1.1)

        result = self.run_cli(
            "validate",
            "--inventory",
            self.public_dir / "inventory.csv",
            "--reviews",
            reviews,
            "--annotations",
            annotations,
            "--classes",
            self.classes_path,
            expect_success=False,
        )

        self.assertNotEqual(result.returncode, 0)
        diagnostic = (result.stdout + result.stderr).lower()
        self.assertTrue(
            "x_center" in diagnostic
            or "coorden" in diagnostic
            or "coordinate" in diagnostic,
            diagnostic,
        )

    def test_validation_requires_expert_state_for_confirmed_annotation(self):
        synthetic_dicom(self.input_dir / "image.dcm", patient_id="PATIENT-A")
        records = self.inventory()
        self.init_templates()
        reviews = self.write_reviews(records, reviewed=False)
        annotations = self.write_annotations(records, with_expert=False)

        result = self.run_cli(
            "validate-annotations",
            "--inventory",
            self.public_dir / "inventory.csv",
            "--reviews",
            reviews,
            "--annotations",
            annotations,
            "--classes",
            self.classes_path,
            expect_success=False,
        )

        self.assertNotEqual(result.returncode, 0)
        diagnostic = (result.stdout + result.stderr).lower()
        self.assertTrue(
            "review" in diagnostic
            or "expert" in diagnostic
            or "revisor" in diagnostic,
            diagnostic,
        )

    def test_undefined_class_blocks_build(self):
        synthetic_dicom(self.input_dir / "image.dcm", patient_id="PATIENT-A")
        records = self.inventory()
        self.init_templates()
        payload = json.loads(self.classes_path.read_text(encoding="utf-8"))
        undefined_name = "hallazgo_sintetico_sin_definir"
        payload["classes"].append(
            {
                "id": 3,
                "name": undefined_name,
                "display_name": "Hallazgo sintético sin definir",
                "enabled": True,
                "clinically_defined": False,
                "description": "Fixture de seguridad; no es una clase clínica.",
            }
        )
        undefined_classes = self.temp_dir / "undefined_test_classes.json"
        undefined_classes.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

        reviews = self.write_reviews(records)
        defined_names = self.export_class_names
        self.export_class_names = [undefined_name]
        try:
            annotations = self.write_annotations(records)
        finally:
            self.export_class_names = defined_names

        result = self.run_cli(
            "build",
            "--input",
            self.input_dir,
            "--output-dir",
            self.public_dir,
            "--private-dir",
            self.private_dir,
            "--reviews",
            reviews,
            "--annotations",
            annotations,
            "--classes",
            undefined_classes,
            "--overwrite",
            expect_success=False,
        )

        self.assertNotEqual(result.returncode, 0)
        diagnostic = (result.stdout + result.stderr).lower()
        self.assertTrue(
            "clin" in diagnostic
            or "confirm" in diagnostic
            or "defin" in diagnostic,
            diagnostic,
        )
        self.assertFalse((self.public_dir / "images" / "clean").exists())

    def test_red_overlay_is_separate_and_clean_png_is_unchanged(self):
        pixels = np.arange(32 * 32, dtype=np.uint16).reshape(32, 32)
        source = self.input_dir / "single.dcm"
        synthetic_dicom(source, patient_id="PATIENT-A", pixels=pixels)
        records = self.inventory()
        self.init_templates()
        self.build_reviewed_dataset(records)

        clean_files = sorted((self.public_dir / "images" / "clean").glob("*.png"))
        overlay_files = sorted((self.public_dir / "overlays").glob("*.png"))
        self.assertEqual(len(clean_files), 1)
        self.assertEqual(len(overlay_files), 1)
        self.assertNotEqual(clean_files[0].resolve(), overlay_files[0].resolve())

        clean = np.asarray(Image.open(clean_files[0]).convert("RGB"))
        overlay = np.asarray(Image.open(overlay_files[0]).convert("RGB"))
        self.assertEqual(clean.shape, overlay.shape)
        overlay_int = overlay.astype(np.int16)
        clean_int = clean.astype(np.int16)
        red_overlay = (
            (overlay_int[..., 0] > overlay_int[..., 1] + 80)
            & (overlay_int[..., 0] > overlay_int[..., 2] + 80)
        )
        red_clean = (
            (clean_int[..., 0] > clean_int[..., 1] + 80)
            & (clean_int[..., 0] > clean_int[..., 2] + 80)
        )
        self.assertGreater(int(red_overlay.sum()), 0)
        self.assertEqual(int(red_clean.sum()), 0)
        self.assertFalse(np.array_equal(clean, overlay))

        expected = self.tool.normalize_dicom_pixels(pydicom.dcmread(source))
        np.testing.assert_array_equal(np.asarray(Image.open(clean_files[0])), expected)

    def test_exports_coco_and_yolo_with_consistent_classes_and_boxes(self):
        for index in range(2):
            synthetic_dicom(
                self.input_dir / f"image-{index}.dcm",
                patient_id=f"PATIENT-{index}",
            )
        records = self.inventory()
        self.init_templates()
        self.build_reviewed_dataset(records, ratios=(1.0, 0.0, 0.0))

        coco_path = self.public_dir / "annotations" / "instances_coco.json"
        self.assertTrue(coco_path.is_file())
        coco = json.loads(coco_path.read_text(encoding="utf-8"))
        categories = {
            category["id"]: category["name"] for category in coco["categories"]
        }
        self.assertEqual(
            categories,
            {
                1: "neumotorax",
                2: "silueta_cardiaca_aumentada",
            },
        )
        self.assertEqual(len(coco["images"]), 2)
        self.assertEqual(len(coco["annotations"]), 2)
        for image_record in coco["images"]:
            file_name = image_record["file_name"].replace("\\", "/")
            self.assertNotIn("overlay", file_name.lower())
            self.assertTrue(
                (self.public_dir / "images" / "clean" / Path(file_name).name).is_file()
            )
        for annotation in coco["annotations"]:
            self.assertIn(annotation["category_id"], categories)
            self.assertEqual(len(annotation["bbox"]), 4)
            self.assertTrue(all(value >= 0 for value in annotation["bbox"]))
            self.assertGreater(annotation["bbox"][2], 0)
            self.assertGreater(annotation["bbox"][3], 0)
            self.assertGreater(annotation["area"], 0)

        yolo_root = self.public_dir / "annotations" / "yolo"
        self.assertTrue((yolo_root / "data.yaml").is_file())
        data_yaml = (yolo_root / "data.yaml").read_text(encoding="utf-8")
        self.assertIn("path: ../..", data_yaml)
        for class_name in categories.values():
            self.assertIn(class_name, data_yaml)
        for list_path in (
            yolo_root / "train.txt",
            yolo_root / "val.txt",
            yolo_root / "test.txt",
        ):
            for relative_path in list_path.read_text(encoding="utf-8").splitlines():
                if relative_path.strip():
                    self.assertTrue((list_path.parent / relative_path).resolve().is_file())
        label_files = sorted((yolo_root / "labels").rglob("*.txt"))
        self.assertEqual(len(label_files), 2)
        observed_yolo_classes = set()
        for label_path in label_files:
            lines = [
                line for line in label_path.read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
            self.assertEqual(len(lines), 1)
            fields = lines[0].split()
            self.assertEqual(len(fields), 5)
            observed_yolo_classes.add(int(fields[0]))
            self.assertTrue(all(0 <= float(value) <= 1 for value in fields[1:]))
        self.assertEqual(observed_yolo_classes, {0, 1})

    def test_patient_group_never_crosses_train_val_test(self):
        for patient_index in range(8):
            for image_index in range(2):
                synthetic_dicom(
                    self.input_dir
                    / f"patient-{patient_index}-image-{image_index}.dcm",
                    patient_id=f"PATIENT-{patient_index}",
                )
        records = self.inventory()
        self.init_templates()
        self.build_reviewed_dataset(records, ratios=(0.5, 0.25, 0.25))

        manifest = {
            self.image_id(record): self.patient_id(record)
            for record in [
                json.loads(line)
                for line in (self.public_dir / "manifest.jsonl")
                .read_text(encoding="utf-8")
                .splitlines()
                if line.strip()
            ]
        }
        splits = json.loads(
            (self.public_dir / "splits.json").read_text(encoding="utf-8")
        )

        patient_to_split = {}
        all_image_ids = []
        for split_name in ("train", "val", "test"):
            members = splits[split_name]
            if isinstance(members, dict):
                members = members.get("image_ids") or members.get("images") or []
            self.assertTrue(members, f"La partición {split_name} quedó vacía")
            for image_id in members:
                if isinstance(image_id, dict):
                    image_id = image_id.get("image_id") or image_id.get("id")
                self.assertIn(image_id, manifest)
                all_image_ids.append(image_id)
                patient_id = manifest[image_id]
                previous = patient_to_split.setdefault(patient_id, split_name)
                self.assertEqual(
                    previous,
                    split_name,
                    f"El paciente {patient_id} aparece en dos particiones",
                )

        self.assertCountEqual(all_image_ids, manifest)
        self.assertEqual(len(all_image_ids), len(set(all_image_ids)))


if __name__ == "__main__":
    unittest.main()
