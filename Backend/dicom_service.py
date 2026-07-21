
from __future__ import annotations

import re
import unicodedata
from datetime import datetime

import pydicom
from pydicom.errors import InvalidDicomError

from models import db, OrdenEstudio, Paciente, Radiografia


class DicomValidationError(ValueError):
    pass


def _text(value) -> str:
    return str(value).strip() if value is not None else ''


def _dicom_date(value):
    raw = _text(value)
    if not raw:
        return None
    try:
        return datetime.strptime(raw[:8], '%Y%m%d').date()
    except (TypeError, ValueError):
        return None


def read_dicom_metadata(stream) -> dict:
    """Lee solo la cabecera y deja el stream listo para volver a utilizarse."""
    try:
        stream.seek(0)
        try:
            dataset = pydicom.dcmread(
                stream,
                stop_before_pixels=True,
                defer_size=1024 * 1024,
                force=False,
            )
        except InvalidDicomError:
            # Algunos equipos exportan un dataset DICOM válido sin el
            # preámbulo de 128 bytes ni la marca DICM. Se permite esa variante
            # y luego se comprueba su estructura mediante los UID obligatorios.
            stream.seek(0)
            dataset = pydicom.dcmread(
                stream,
                stop_before_pixels=True,
                defer_size=1024 * 1024,
                force=True,
            )
    except (InvalidDicomError, EOFError, OSError, ValueError) as exc:
        raise DicomValidationError('El archivo no es un DICOM valido') from exc
    finally:
        try:
            stream.seek(0)
        except (AttributeError, OSError):
            pass

    patient_name_raw = _text(dataset.get('PatientName'))
    metadata = {
        'sop_class_uid': _text(dataset.get('SOPClassUID')),
        'patient_name': re.sub(r'\s+', ' ', patient_name_raw.replace('^', ' ')).strip(),
        'patient_name_raw': patient_name_raw,
        'patient_id': _text(dataset.get('PatientID')),
        'birth_date': _dicom_date(dataset.get('PatientBirthDate')),
        'sex': _text(dataset.get('PatientSex')).upper(),
        'accession_number': _text(dataset.get('AccessionNumber')),
        'study_instance_uid': _text(dataset.get('StudyInstanceUID')),
        'series_instance_uid': _text(dataset.get('SeriesInstanceUID')),
        'sop_instance_uid': _text(dataset.get('SOPInstanceUID')),
        'modality': _text(dataset.get('Modality')).upper(),
        'study_date': _dicom_date(dataset.get('StudyDate')),
        # Datos tecnicos utiles para completar el formulario. Son opcionales
        # porque no todos los equipos/modalidades los escriben.
        'view_position': _text(dataset.get('ViewPosition')).upper(),
        'study_description': _text(dataset.get('StudyDescription')),
        'series_description': _text(dataset.get('SeriesDescription')),
        'body_part_examined': _text(dataset.get('BodyPartExamined')),
        'institutional_department_name': _text(
            dataset.get('InstitutionalDepartmentName')
        ),
    }
    if not metadata['sop_instance_uid']:
        raise DicomValidationError('El DICOM no contiene SOPInstanceUID')
    if not metadata['study_instance_uid']:
        raise DicomValidationError('El DICOM no contiene StudyInstanceUID')
    if not metadata['sop_class_uid']:
        raise DicomValidationError('El DICOM no contiene SOPClassUID')
    return metadata


def metadata_to_json(metadata: dict) -> dict:
    return {
        key: value.isoformat() if hasattr(value, 'isoformat') else value
        for key, value in metadata.items()
    }


def normalize_name(value: str) -> str:
    decomposed = unicodedata.normalize('NFKD', value or '')
    ascii_name = ''.join(char for char in decomposed if not unicodedata.combining(char))
    return ' '.join(re.findall(r'[a-z0-9]+', ascii_name.casefold()))


def normalize_patient_identifier(value) -> str:
    """Normaliza un identificador completo sin permitir coincidencias parciales."""
    decomposed = unicodedata.normalize('NFKD', _text(value))
    ascii_value = ''.join(
        char for char in decomposed if not unicodedata.combining(char)
    )
    return ''.join(re.findall(r'[a-z0-9]+', ascii_value.casefold()))


def _name_matches(metadata: dict, patient: Paciente) -> bool:
    raw = metadata.get('patient_name_raw') or metadata.get('patient_name') or ''
    dicom_name = normalize_name(raw.replace('^', ' '))
    if not dicom_name:
        return False
    normal = normalize_name(f'{patient.nombre} {patient.apellido}')
    reversed_name = normalize_name(f'{patient.apellido} {patient.nombre}')
    return dicom_name in {normal, reversed_name} or sorted(dicom_name.split()) == sorted(normal.split())


def _sex_code(value: str) -> str:
    normalized = normalize_name(value)
    mapping = {
        'm': 'M', 'masculino': 'M', 'male': 'M',
        'f': 'F', 'femenino': 'F', 'female': 'F',
        'o': 'O', 'otro': 'O', 'other': 'O',
    }
    return mapping.get(normalized, normalized.upper())


def _patient_id_matches(metadata: dict) -> tuple[set[int], list[str]]:
    patient_id = normalize_patient_identifier(metadata.get('patient_id'))
    if not patient_id:
        return set(), []

    history_matches = set()
    if patient_id.isdigit():
        patient = db.session.get(Paciente, int(patient_id))
        if patient:
            history_matches.add(patient.historia)

    ci_matches = {
        patient.historia
        for patient in Paciente.query.all()
        if normalize_patient_identifier(patient.ci) == patient_id
    }
    reasons = []
    if history_matches:
        reasons.append('PatientID coincide con la historia clinica')
    if ci_matches:
        reasons.append('PatientID coincide con el CI')
    patient_ids = history_matches | ci_matches
    if history_matches and ci_matches and history_matches != ci_matches:
        reasons.append('PatientID coincide con la historia de un paciente y el CI de otro')
    return patient_ids, reasons


def _accession_order(metadata: dict):
    accession = (metadata.get('accession_number') or '').strip()
    if not accession or not accession.isdigit():
        return None
    # Los equipos suelen rellenar AccessionNumber con ceros a la izquierda.
    return db.session.get(OrdenEstudio, int(accession))


def _patient_json(patient: Paciente) -> dict:
    return {
        'historia': patient.historia,
        'ci': patient.ci,
        'nombre': patient.nombre,
        'apellido': patient.apellido,
        'nombre_completo': f'{patient.nombre} {patient.apellido}',
        'fecha_nac': patient.fecha_nac.isoformat() if patient.fecha_nac else None,
        'sexo': patient.sexo,
    }


def _weak_checks(metadata: dict, patient: Paciente) -> tuple[list[str], list[str], int]:
    matches, warnings, bonus = [], [], 0
    if metadata.get('patient_name'):
        if _name_matches(metadata, patient):
            matches.append('Nombre DICOM coincide con el paciente')
            bonus += 20
        else:
            warnings.append('El nombre DICOM difiere del paciente')
    if metadata.get('birth_date'):
        if metadata['birth_date'] == patient.fecha_nac:
            matches.append('Fecha de nacimiento coincide')
            bonus += 10
        else:
            warnings.append('La fecha de nacimiento DICOM difiere del paciente')
    if metadata.get('sex'):
        if _sex_code(metadata['sex']) == _sex_code(patient.sexo):
            matches.append('Sexo coincide')
            bonus += 5
        else:
            warnings.append('El sexo DICOM difiere del paciente')
    return matches, warnings, bonus


def find_dicom_matches(metadata: dict) -> dict:
    """Devuelve candidatos pendientes sin autoasociar resultados ambiguos."""
    patient_ids, id_reasons = _patient_id_matches(metadata)
    accession_order = _accession_order(metadata)
    blocking = []
    if len(patient_ids) > 1:
        blocking.append('PatientID identifica a pacientes diferentes por historia clinica y CI')
    if accession_order and patient_ids and accession_order.paciente_id not in patient_ids:
        blocking.append('AccessionNumber y PatientID apuntan a pacientes diferentes')

    pending_orders = OrdenEstudio.query.filter_by(estado='Pendiente').all()
    candidates = []
    for order in pending_orders:
        patient = order.paciente
        accession_match = accession_order is not None and accession_order.orden_id == order.orden_id
        patient_id_match = patient.historia in patient_ids
        name_match = _name_matches(metadata, patient)
        if not (accession_match or patient_id_match or name_match):
            continue

        reasons, warnings, bonus = _weak_checks(metadata, patient)
        score = bonus
        if accession_match:
            score += 100
            reasons.insert(0, 'AccessionNumber coincide exactamente con la orden')
        if patient_id_match:
            score += 70
            reasons.extend(id_reasons)
        if name_match and not any(reason.startswith('Nombre DICOM') for reason in reasons):
            score += 20
            reasons.append('Nombre DICOM coincide de forma normalizada')
        candidates.append({
            'orden_id': order.orden_id,
            'fecha': order.fecha_orden.isoformat() if order.fecha_orden else None,
            'tipo_estudio': order.tipo_estudio,
            'estado': order.estado,
            'score': score,
            'strong_match': accession_match or patient_id_match,
            'reasons': list(dict.fromkeys(reasons)),
            'warnings': warnings,
            'patient': _patient_json(patient),
        })

    candidates.sort(key=lambda item: (-item['score'], item['orden_id']))
    level, recommended = 'none', None
    reasons = list(blocking)
    if blocking:
        level = 'conflict'
    elif accession_order and accession_order.estado != 'Pendiente':
        level = 'conflict'
        reasons.append(f'La orden indicada por AccessionNumber esta en estado {accession_order.estado}')
    elif candidates:
        top = candidates[0]
        tied = [candidate for candidate in candidates if candidate['score'] == top['score']]
        if len(tied) > 1:
            level = 'ambiguous'
            reasons.append('Hay mas de una orden con el mismo nivel de coincidencia')
        elif top['strong_match'] and not top['warnings']:
            # PatientID solo es exacto cuando deja una unica orden pendiente.
            strong_for_patient = [c for c in candidates if c['strong_match']]
            if accession_order or len(strong_for_patient) == 1:
                level = 'exact'
                recommended = top['orden_id']
                reasons.extend(top['reasons'])
            else:
                level = 'ambiguous'
                reasons.append('El paciente tiene varias ordenes pendientes')
        else:
            level = 'suggestion'
            if len(candidates) == 1:
                # Se propone para que el tecnico pueda revisarla, pero sigue sin
                # autorizarse la seleccion automatica de una coincidencia debil.
                recommended = top['orden_id']
            reasons.extend(top['warnings'] or top['reasons'])

    return {
        'level': level,
        'recommended_order_id': recommended,
        'auto_select_allowed': level == 'exact' and recommended is not None,
        'requires_confirmation': level != 'exact',
        'blocking': bool(blocking),
        'reasons': list(dict.fromkeys(reasons)),
        'candidates': candidates,
    }


def validate_selected_order(metadata: dict, order: OrdenEstudio) -> dict:
    """Clasifica la seleccion; contradicciones de identidad nunca se confirman."""
    patient_ids, id_reasons = _patient_id_matches(metadata)
    accession_order = _accession_order(metadata)
    blocked, reasons = [], []

    if len(patient_ids) > 1:
        blocked.append('PatientID identifica pacientes diferentes por historia clinica y CI')
    if accession_order and patient_ids and accession_order.paciente_id not in patient_ids:
        blocked.append('AccessionNumber y PatientID apuntan a pacientes diferentes')
    if accession_order and accession_order.orden_id != order.orden_id:
        blocked.append(f'AccessionNumber pertenece a la orden {accession_order.orden_id}, no a la seleccionada')
    if len(patient_ids) == 1 and order.paciente_id not in patient_ids:
        blocked.append('PatientID pertenece a otro paciente')

    accession_match = accession_order is not None and accession_order.orden_id == order.orden_id
    patient_id_match = order.paciente_id in patient_ids
    if accession_match:
        reasons.append('AccessionNumber coincide exactamente con la orden seleccionada')
    if patient_id_match:
        reasons.extend(id_reasons)

    weak_matches, warnings, _ = _weak_checks(metadata, order.paciente)
    reasons.extend(weak_matches)
    if not accession_match and not patient_id_match:
        warnings.append('No hay coincidencia exacta por AccessionNumber, historia clinica o CI')

    if blocked:
        level = 'blocked'
    elif (accession_match or patient_id_match) and not warnings:
        level = 'exact'
    else:
        level = 'non_exact'
    return {
        'level': level,
        'blocked': bool(blocked),
        'requires_confirmation': level == 'non_exact',
        'reasons': list(dict.fromkeys(reasons)),
        'warnings': list(dict.fromkeys(warnings)),
        'blocking_reasons': list(dict.fromkeys(blocked)),
    }


def find_duplicate(metadata: dict, checksum: str | None = None):
    sop_uid = metadata.get('sop_instance_uid')
    if sop_uid:
        duplicate = Radiografia.query.filter_by(sop_instance_uid=sop_uid).first()
        if duplicate:
            return duplicate, 'SOPInstanceUID ya fue registrado'
    if checksum:
        duplicate = Radiografia.query.filter_by(dicom_sha256=checksum).first()
        if duplicate:
            return duplicate, 'El contenido del archivo DICOM ya fue registrado'
    return None, None
