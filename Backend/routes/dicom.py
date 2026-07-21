import hashlib
import os
from pathlib import PurePosixPath
import re
import tempfile
import uuid

from flask import Blueprint, current_app, jsonify, request, send_file, url_for
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from dicom_service import (
    DicomValidationError,
    find_dicom_matches,
    find_duplicate,
    metadata_to_json,
    normalize_name,
    normalize_patient_identifier,
    read_dicom_metadata,
    validate_selected_order,
)
from models import db, Estudio, OrdenEstudio, Radiografia, Tecnico


dicom_bp = Blueprint('dicom', __name__)

UPLOAD_FOLDER = os.path.abspath(
    os.path.join(os.path.dirname(__file__), '..', 'storage', 'dicom')
)
os.makedirs(UPLOAD_FOLDER, exist_ok=True)


def _error(message, status=400, **extra):
    payload = {'success': False, 'message': message}
    payload.update(extra)
    return jsonify(payload), status


def _bool_form(name):
    return str(request.form.get(name, '')).strip().casefold() in {'1', 'true', 'si', 'sí', 'yes'}


def _file_reference(uploaded, index):
    return {
        'index': index,
        'filename': os.path.basename(uploaded.filename or ''),
    }


def _uploaded_files():
    """Obtiene un lote ``files`` o el campo historico ``file``."""
    uploaded_files = request.files.getlist('files')
    if not uploaded_files:
        uploaded_files = request.files.getlist('files[]')
    if not uploaded_files:
        uploaded_files = request.files.getlist('file')
    if not uploaded_files:
        return None, _error('No se envio ningun archivo DICOM')

    maximum = int(current_app.config.get('MAX_DICOM_FILES', 100))
    if len(uploaded_files) > maximum:
        return None, _error(
            f'Solo se permiten hasta {maximum} archivos DICOM por estudio',
            413,
            cantidad_recibida=len(uploaded_files),
        )
    for index, uploaded in enumerate(uploaded_files):
        if not uploaded or not uploaded.filename:
            return None, _error(
                'Uno de los archivos no tiene nombre',
                422,
                failed_file=_file_reference(uploaded, index),
            )
    return uploaded_files, None


def _uploaded_file():
    uploaded_files, error = _uploaded_files()
    if error:
        return None, error
    if len(uploaded_files) != 1:
        return None, _error(
            'Este analisis acepta un solo DICOM; use el registro por lote para guardar varios',
            400,
            cantidad_recibida=len(uploaded_files),
        )
    return uploaded_files[0], None


def _read_metadata(uploaded, index=0):
    try:
        return read_dicom_metadata(uploaded.stream), None
    except DicomValidationError as exc:
        return None, _error(
            f'Archivo {index + 1} ({os.path.basename(uploaded.filename)}): {exc}',
            422,
            failed_file=_file_reference(uploaded, index),
        )


def _duplicate_json(duplicate, reason, **extra):
    payload = {
        'reason': reason,
        'radiografia_id': duplicate.radiografia_id,
        'estudio_id': duplicate.estudio_id,
        'sop_instance_uid': duplicate.sop_instance_uid,
    }
    payload.update(extra)
    return payload


def _stream_checksum(uploaded):
    """Calcula el SHA-256 sin conservar el archivo ni alterar su posicion."""
    digest = hashlib.sha256()
    try:
        uploaded.stream.seek(0)
        while True:
            chunk = uploaded.stream.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
        return digest.hexdigest()
    finally:
        try:
            uploaded.stream.seek(0)
        except (AttributeError, OSError):
            pass


@dicom_bp.route('/api/dicom/analyze', methods=['POST'])
@dicom_bp.route('/api/dicom/preanalyze', methods=['POST'])
def analyze_dicom():
    """Lee cabeceras desde el multipart sin conservar el archivo."""
    uploaded, error = _uploaded_file()
    if error:
        return error
    metadata, error = _read_metadata(uploaded)
    if error:
        return error

    match = find_dicom_matches(metadata)
    # La identificacion de la orden y la posibilidad de registrar el archivo
    # son resultados distintos. Se conserva la coincidencia original para que
    # la interfaz permita consultar/seleccionar una orden aunque el DICOM ya
    # exista; el bloqueo de duplicidad sigue aplicandose al registro.
    identification_match = {
        key: value for key, value in match.items() if key != 'candidates'
    }
    duplicate, duplicate_reason = find_duplicate(metadata)
    duplicate_extra = {}
    if duplicate:
        checksum = _stream_checksum(uploaded)
        if duplicate.dicom_sha256:
            same_content = duplicate.dicom_sha256 == checksum
            duplicate_extra = {
                'same_content': same_content,
                'conflict_kind': 'same_file' if same_content else 'reused_sop_instance_uid',
            }
            if same_content:
                duplicate_reason = (
                    f'Este mismo DICOM ya fue registrado en el estudio N.\u00ba '
                    f'{duplicate.estudio_id} (radiografia N.\u00ba {duplicate.radiografia_id})'
                )
            else:
                duplicate_reason = (
                    'El archivo reutiliza un SOPInstanceUID ya registrado en el estudio '
                    f'N.\u00ba {duplicate.estudio_id}, pero contiene metadatos o contenido '
                    'distintos. No reasigne una imagen DICOM a otro paciente; exporte una '
                    'radiografia nueva con UID nuevos'
                )
    duplicate_payload = (
        _duplicate_json(duplicate, duplicate_reason, **duplicate_extra)
        if duplicate else None
    )
    if duplicate:
        match['level'] = 'conflict'
        match['auto_select_allowed'] = False
        match['requires_confirmation'] = False
        match['blocking'] = True
        match['reasons'] = list(dict.fromkeys(
            [duplicate_reason] + match.get('reasons', [])
        ))

    return jsonify({
        'success': True,
        'metadata': metadata_to_json(metadata),
        'identification_match': identification_match,
        'match': {key: value for key, value in match.items() if key != 'candidates'},
        'candidates': match['candidates'],
        'duplicate': duplicate_payload,
    }), 200


def _resolve_technician():
    technician_id = request.form.get('tecnico_id')
    user_id = request.form.get('usuario_id')
    technician = None
    try:
        if technician_id not in (None, ''):
            technician = db.session.get(Tecnico, int(technician_id))
        elif user_id not in (None, ''):
            technician = Tecnico.query.filter_by(usuario_id=int(user_id)).first()
    except (TypeError, ValueError):
        return None, 'El identificador del tecnico no es valido'

    if not technician:
        return None, 'Tecnico no encontrado'
    if user_id not in (None, ''):
        try:
            if technician.usuario_id != int(user_id):
                return None, 'tecnico_id y usuario_id no pertenecen al mismo tecnico'
        except (TypeError, ValueError):
            return None, 'El identificador de usuario no es valido'
    return technician, None


def _stage_upload(uploaded):
    max_size = current_app.config.get('MAX_DICOM_FILE_SIZE', 1024 * 1024 * 1024)
    digest = hashlib.sha256()
    size = 0
    descriptor, temp_path = tempfile.mkstemp(prefix='.pending-', suffix='.dcm', dir=UPLOAD_FOLDER)
    try:
        uploaded.stream.seek(0)
        with os.fdopen(descriptor, 'wb') as destination:
            while True:
                chunk = uploaded.stream.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > max_size:
                    raise DicomValidationError('El archivo DICOM supera el tamano permitido')
                digest.update(chunk)
                destination.write(chunk)
            destination.flush()
            os.fsync(destination.fileno())
        if size == 0:
            raise DicomValidationError('El archivo DICOM esta vacio')
        return temp_path, digest.hexdigest(), size
    except Exception:
        try:
            os.close(descriptor)
        except OSError:
            pass
        if os.path.exists(temp_path):
            os.remove(temp_path)
        raise
    finally:
        try:
            uploaded.stream.seek(0)
        except (AttributeError, OSError):
            pass


def _uid_storage_component(value, fallback):
    """Convierte un UID en un componente seguro y acotado para Windows."""
    uid = str(value or '').strip()
    if len(uid) <= 64 and re.fullmatch(r'[0-9]+(?:\.[0-9]+)*', uid):
        return uid
    if uid:
        return f'uid-{hashlib.sha256(uid.encode("utf-8")).hexdigest()[:32]}'
    return fallback


def _storage_filename(metadata):
    sop_component = _uid_storage_component(
        metadata.get('sop_instance_uid'),
        uuid.uuid4().hex,
    )
    return f'{sop_component}.dcm'


def _storage_relative_path(study_id, metadata, filename):
    """Organiza cada DICOM por estudio y serie sin exponer datos del paciente."""
    series_component = _uid_storage_component(
        metadata.get('series_instance_uid'),
        'sin-serie',
    )
    return str(PurePosixPath(
        f'estudio_{int(study_id)}',
        f'serie_{series_component}',
        filename,
    ))


def _storage_file_path(relative_path):
    """Resuelve una ruta relativa almacenada y bloquea escapes del directorio DICOM."""
    raw_path = str(relative_path or '').strip()
    portable_path = raw_path.replace('\\', '/')
    path = PurePosixPath(portable_path)
    if (
        not raw_path
        or '\x00' in raw_path
        or path.is_absolute()
        or os.path.isabs(raw_path)
        or os.path.splitdrive(raw_path)[0]
        or any(part in {'', '.', '..'} for part in path.parts)
    ):
        raise ValueError('Ruta DICOM invalida')

    root = os.path.abspath(UPLOAD_FOLDER)
    candidate = os.path.abspath(os.path.join(root, *path.parts))
    real_root = os.path.normcase(os.path.realpath(root))
    real_candidate = os.path.normcase(os.path.realpath(candidate))
    try:
        if os.path.commonpath([real_root, real_candidate]) != real_root:
            raise ValueError('Ruta DICOM invalida')
    except ValueError as exc:
        raise ValueError('Ruta DICOM invalida') from exc
    return candidate


def _publish_staged_file(temp_path, relative_path):
    """Reserva el destino sin sobrescribir y publica con reemplazo atomico."""
    final_path = _storage_file_path(relative_path)
    os.makedirs(os.path.dirname(final_path), exist_ok=True)
    with open(final_path, 'xb'):
        pass
    try:
        os.replace(temp_path, final_path)
    except Exception:
        if os.path.exists(final_path):
            os.remove(final_path)
        raise
    return final_path


def _radiography_from(metadata, study, filename, uploaded, checksum, size):
    return Radiografia(
        estudio_id=study.estudio_id,
        ruta_archivo=filename,
        prediccion=None,
        proyeccion=request.form.get('proyeccion') or None,
        probabilidad=None,
        dicom_patient_name=metadata.get('patient_name_raw'),
        dicom_patient_id=metadata.get('patient_id'),
        dicom_birth_date=metadata.get('birth_date'),
        dicom_sex=metadata.get('sex'),
        accession_number=metadata.get('accession_number'),
        study_instance_uid=metadata.get('study_instance_uid'),
        series_instance_uid=metadata.get('series_instance_uid'),
        sop_instance_uid=metadata.get('sop_instance_uid') or None,
        modality=metadata.get('modality'),
        dicom_study_date=metadata.get('study_date'),
        original_filename=os.path.basename(uploaded.filename)[:255],
        dicom_sha256=checksum,
        file_size=size,
    )


def _cleanup_files(paths):
    for path in paths:
        if path and os.path.isfile(path):
            try:
                os.remove(path)
            except OSError:
                current_app.logger.exception('No se pudo limpiar el archivo DICOM %s', path)
                continue
        if not path:
            continue

        # Una publicacion revertida no debe dejar carpetas estudio/serie vacias.
        root = os.path.abspath(UPLOAD_FOLDER)
        parent = os.path.dirname(os.path.abspath(path))
        try:
            inside_storage = os.path.commonpath([root, parent]) == root
        except ValueError:
            inside_storage = False
        while inside_storage and parent != root:
            try:
                os.rmdir(parent)
            except OSError:
                break
            parent = os.path.dirname(parent)


def _canonical_accession(value):
    value = (value or '').strip()
    if value.isdigit():
        return str(int(value))
    return value.casefold()


def _canonical_patient_name(metadata):
    value = metadata.get('patient_name_raw') or metadata.get('patient_name') or ''
    return ' '.join(sorted(normalize_name(value.replace('^', ' ')).split()))


def _batch_consistency(metadata_items, order):
    """Impide mezclar pacientes u ordenes dentro de un mismo estudio."""
    blocking = []
    study_uids = {
        item.get('study_instance_uid') for item in metadata_items
        if item.get('study_instance_uid')
    }
    if len(study_uids) > 1:
        blocking.append('Los archivos pertenecen a StudyInstanceUID diferentes')

    accessions = {
        _canonical_accession(item.get('accession_number'))
        for item in metadata_items if item.get('accession_number')
    }
    if len(accessions) > 1:
        blocking.append('Los archivos contienen AccessionNumber diferentes')

    names = {
        _canonical_patient_name(item) for item in metadata_items
        if _canonical_patient_name(item)
    }
    if len(names) > 1:
        blocking.append('Los archivos contienen nombres de paciente diferentes')

    birth_dates = {item.get('birth_date') for item in metadata_items if item.get('birth_date')}
    if len(birth_dates) > 1:
        blocking.append('Los archivos contienen fechas de nacimiento diferentes')

    sexes = {
        normalize_name(item.get('sex') or '') for item in metadata_items if item.get('sex')
    }
    if len(sexes) > 1:
        blocking.append('Los archivos contienen sexos de paciente diferentes')

    expected_patient_ids = {
        normalize_patient_identifier(value)
        for value in (order.paciente_id, order.paciente.ci)
        if normalize_patient_identifier(value)
    }
    received_patient_ids = {
        normalize_patient_identifier(item.get('patient_id'))
        for item in metadata_items if item.get('patient_id')
    }
    received_patient_ids.discard('')
    unknown_patient_ids = received_patient_ids - expected_patient_ids
    known_patient_ids = received_patient_ids & expected_patient_ids
    if len(unknown_patient_ids) > 1 or (unknown_patient_ids and known_patient_ids):
        blocking.append('Los archivos contienen PatientID incompatibles entre si')

    series_uids = {
        item.get('series_instance_uid') for item in metadata_items
        if item.get('series_instance_uid')
    }
    return {
        'blocked': bool(blocking),
        'blocking_reasons': list(dict.fromkeys(blocking)),
        'study_instance_uid': next(iter(study_uids)) if len(study_uids) == 1 else None,
        'cantidad_series': len(series_uids),
        'series_instance_uids': sorted(series_uids),
    }


def _registration_item_json(item):
    radiography = item['radiography']
    metadata = item['metadata']
    object_uid = metadata.get('sop_instance_uid') or radiography.ruta_archivo
    return {
        'index': item['index'],
        'radiografia_id': radiography.radiografia_id,
        'nombre_archivo': item['file']['filename'],
        'metadata': metadata_to_json(metadata),
        'validation': item['validation'],
        'url': url_for(
            'dicom.wado_uri', requestType='WADO', objectUID=object_uid
        ),
    }


def _finish_registration(uploaded_files, metadata_items, order, technician=None, study=None):
    """Guarda un estudio completo; cualquier fallo revierte BD y todos los archivos."""
    confirmation = _bool_form('confirm_mismatch') or _bool_form('confirmMismatch')
    items = []
    for index, (uploaded, metadata) in enumerate(zip(uploaded_files, metadata_items)):
        items.append({
            'index': index,
            'uploaded': uploaded,
            'file': _file_reference(uploaded, index),
            'metadata': metadata,
            'validation': validate_selected_order(metadata, order),
        })

    blocked = [item for item in items if item['validation']['blocked']]
    consistency_metadata = list(metadata_items)
    if study is not None:
        consistency_metadata = [
            {
                'patient_name_raw': radiography.dicom_patient_name,
                'patient_id': radiography.dicom_patient_id,
                'birth_date': radiography.dicom_birth_date,
                'sex': radiography.dicom_sex,
                'accession_number': radiography.accession_number,
                'study_instance_uid': radiography.study_instance_uid,
                'series_instance_uid': radiography.series_instance_uid,
            }
            for radiography in study.radiografias
        ] + consistency_metadata
    batch_validation = _batch_consistency(consistency_metadata, order)
    if blocked or batch_validation['blocked']:
        db.session.rollback()
        compatibility_validation = items[0]['validation'].copy()
        if batch_validation['blocked']:
            compatibility_validation.update({
                'level': 'blocked',
                'blocked': True,
                'requires_confirmation': False,
                'blocking_reasons': list(dict.fromkeys(
                    compatibility_validation.get('blocking_reasons', [])
                    + batch_validation['blocking_reasons']
                )),
            })
        failed_files = [
            {**item['file'], 'validation': item['validation']} for item in blocked
        ]
        if batch_validation['blocked']:
            failed_files.extend({
                **item['file'],
                'blocking_reasons': batch_validation['blocking_reasons'],
            } for item in items if item not in blocked)
        return _error(
            'El lote mezcla identificadores de paciente, orden o estudio incompatibles',
            409,
            batch_validation=batch_validation,
            failed_files=failed_files,
            validations=[
                {**item['file'], 'validation': item['validation']} for item in items
            ],
            validation=compatibility_validation,
        )

    requiring_confirmation = [
        item for item in items if item['validation']['requires_confirmation']
    ]
    if requiring_confirmation and not confirmation:
        db.session.rollback()
        return _error(
            'Una o mas coincidencias no son exactas; se requiere confirmacion explicita del tecnico',
            409,
            requires_confirmation=True,
            files_requiring_confirmation=[
                {**item['file'], 'validation': item['validation']}
                for item in requiring_confirmation
            ],
            batch_validation=batch_validation,
            validation=items[0]['validation'],
            metadata=metadata_to_json(items[0]['metadata']),
        )

    staged_paths = []
    published_paths = []
    current_item = None
    try:
        seen_sops = {}
        seen_hashes = {}
        for item in items:
            current_item = item
            try:
                temp_path, checksum, size = _stage_upload(item['uploaded'])
            except DicomValidationError as exc:
                db.session.rollback()
                _cleanup_files(staged_paths)
                status = 413 if 'tamano' in str(exc).casefold() else 422
                return _error(
                    f"Archivo {item['index'] + 1} ({item['file']['filename']}): {exc}",
                    status,
                    failed_file=item['file'],
                )

            item.update({
                'temp_path': temp_path,
                'checksum': checksum,
                'size': size,
                'filename': _storage_filename(item['metadata']),
            })
            staged_paths.append(temp_path)

            sop_uid = item['metadata'].get('sop_instance_uid')
            if sop_uid in seen_sops:
                db.session.rollback()
                _cleanup_files(staged_paths)
                return _error(
                    'El lote contiene el mismo SOPInstanceUID mas de una vez',
                    409,
                    failed_file=item['file'],
                    duplicate_of=seen_sops[sop_uid],
                )
            if checksum in seen_hashes:
                db.session.rollback()
                _cleanup_files(staged_paths)
                return _error(
                    'El lote contiene dos archivos DICOM con el mismo contenido',
                    409,
                    failed_file=item['file'],
                    duplicate_of=seen_hashes[checksum],
                )
            seen_sops[sop_uid] = item['file']
            seen_hashes[checksum] = item['file']

            duplicate_by_sop, sop_reason = find_duplicate(item['metadata'])
            duplicate_by_hash, hash_reason = find_duplicate({}, checksum)
            duplicate = duplicate_by_sop or duplicate_by_hash
            if duplicate:
                if (
                    duplicate_by_sop and duplicate_by_sop.dicom_sha256
                    and duplicate_by_sop.dicom_sha256 != checksum
                ):
                    reason = (
                        'el archivo reutiliza un SOPInstanceUID ya registrado, pero contiene '
                        'metadatos o contenido distintos; no reasigne una imagen DICOM a otro '
                        'paciente y exporte una radiografia nueva con UID nuevos'
                    )
                else:
                    reason = sop_reason if duplicate_by_sop else hash_reason
                db.session.rollback()
                _cleanup_files(staged_paths)
                return _error(
                    f"Archivo {item['index'] + 1} ({item['file']['filename']}): {reason}",
                    409,
                    failed_file=item['file'],
                    duplicate=_duplicate_json(duplicate, reason),
                )

        if study is None:
            study = Estudio(
                orden_id=order.orden_id,
                tecnico_id=technician.tecnico_id,
                especialista_id=None,
                estado='En proceso',
                descripcion=request.form.get('descripcion') or None,
                formato=request.form.get('formato', ''),
                proyeccion=request.form.get('proyeccion', ''),
                cama_fact=request.form.get('camaFact', request.form.get('cama_fact', '')),
                servicio=request.form.get('servicio', ''),
            )
            db.session.add(study)
            db.session.flush()

        for item in items:
            item['storage_path'] = _storage_relative_path(
                study.estudio_id,
                item['metadata'],
                item['filename'],
            )
            radiography = _radiography_from(
                item['metadata'], study, item['storage_path'], item['uploaded'],
                item['checksum'], item['size'],
            )
            item['radiography'] = radiography
            db.session.add(radiography)

        # Fuerza restricciones UID/hash antes de publicar archivos definitivos.
        db.session.flush()

        for item in items:
            current_item = item
            final_path = _publish_staged_file(
                item['temp_path'],
                item['storage_path'],
            )
            published_paths.append(final_path)
            staged_paths.remove(item['temp_path'])
            item['temp_path'] = None

        # La orden solo queda realizada cuando todas las imagenes estan en disco.
        study.estado = 'Realizado'
        order.estado = 'Realizado'
        db.session.flush()
        db.session.commit()
    except FileExistsError:
        db.session.rollback()
        _cleanup_files(staged_paths + published_paths)
        failed_file = current_item['file'] if current_item else None
        return _error(
            'Ya existe un archivo almacenado para uno de los SOPInstanceUID',
            409,
            failed_file=failed_file,
        )
    except IntegrityError:
        db.session.rollback()
        _cleanup_files(staged_paths + published_paths)
        failed_file = current_item['file'] if current_item else None
        return _error(
            'Otro registro guardo uno de estos DICOM al mismo tiempo; el lote fue revertido',
            409,
            failed_file=failed_file,
        )
    except Exception as exc:
        db.session.rollback()
        _cleanup_files(staged_paths + published_paths)
        current_app.logger.exception('No se pudo registrar el lote DICOM')
        return _error(
            f'No se pudo registrar el lote DICOM: {exc}',
            500,
            failed_file=current_item['file'] if current_item else None,
        )

    radiographies = [_registration_item_json(item) for item in items]
    first = radiographies[0]
    modalities = sorted({item['metadata'].get('modality') for item in items if item['metadata'].get('modality')})
    return jsonify({
        'success': True,
        'message': (
            'Estudio y DICOM registrado correctamente' if len(items) == 1
            else f'Estudio y {len(items)} DICOM registrados correctamente'
        ),
        'estudio_id': study.estudio_id,
        'orden_id': order.orden_id,
        'cantidad_imagenes': len(items),
        'cantidad_archivos': len(items),
        'radiografias': radiographies,
        'radiografia_ids': [item['radiografia_id'] for item in radiographies],
        'metadatos': [item['metadata'] for item in radiographies],
        'resumen': {
            'study_instance_uid': batch_validation['study_instance_uid'],
            'cantidad_series': batch_validation['cantidad_series'],
            'series_instance_uids': batch_validation['series_instance_uids'],
            'modalidades': modalities,
        },
        'batch_validation': batch_validation,
        # Campos historicos conservados para clientes que cargan una imagen.
        'radiografia_id': first['radiografia_id'],
        'metadata': first['metadata'],
        'validation': first['validation'],
        'url': first['url'],
    }), 201


@dicom_bp.route('/api/dicom/register', methods=['POST'])
@dicom_bp.route('/api/dicom/complete', methods=['POST'])
@dicom_bp.route('/api/dicom/finalize', methods=['POST'])
def register_dicom():
    """Crea un Estudio con una o varias Radiografias en una sola operacion."""
    uploaded_files, error = _uploaded_files()
    if error:
        return error

    metadata_items = []
    for index, uploaded in enumerate(uploaded_files):
        metadata, error = _read_metadata(uploaded, index)
        if error:
            return error
        metadata_items.append(metadata)

    try:
        order_id = int(request.form.get('orden_id', ''))
    except (TypeError, ValueError):
        return _error('Falta un orden_id valido')

    try:
        order = db.session.execute(
            select(OrdenEstudio)
            .where(OrdenEstudio.orden_id == order_id)
            .with_for_update()
        ).scalar_one_or_none()
        if not order:
            db.session.rollback()
            return _error('Orden no encontrada', 404)
        if order.estado != 'Pendiente':
            db.session.rollback()
            return _error(f'La orden no esta pendiente (estado: {order.estado})', 409)

        technician, technician_error = _resolve_technician()
        if technician_error:
            db.session.rollback()
            return _error(technician_error, 404)
        return _finish_registration(
            uploaded_files, metadata_items, order, technician=technician
        )
    except Exception as exc:
        db.session.rollback()
        current_app.logger.exception('Error preparando el registro DICOM')
        return _error(f'No se pudo preparar el registro DICOM: {exc}', 500)


@dicom_bp.route('/api/dicom/upload', methods=['POST'])
def upload_dicom():
    """Compatibilidad: acepta lote por orden o agrega el lote al estudio creado."""
    if request.form.get('orden_id'):
        return register_dicom()

    uploaded_files, error = _uploaded_files()
    if error:
        return error
    metadata_items = []
    for index, uploaded in enumerate(uploaded_files):
        metadata, error = _read_metadata(uploaded, index)
        if error:
            return error
        metadata_items.append(metadata)
    try:
        study_id = int(request.form.get('estudio_id', ''))
    except (TypeError, ValueError):
        return _error('Falta un estudio_id valido')

    try:
        study = db.session.execute(
            select(Estudio).where(Estudio.estudio_id == study_id).with_for_update()
        ).scalar_one_or_none()
        if not study:
            db.session.rollback()
            return _error('Estudio no encontrado', 404)
        order = db.session.execute(
            select(OrdenEstudio)
            .where(OrdenEstudio.orden_id == study.orden_id)
            .with_for_update()
        ).scalar_one()
        return _finish_registration(uploaded_files, metadata_items, order, study=study)
    except Exception as exc:
        db.session.rollback()
        current_app.logger.exception('Error preparando la carga DICOM compatible')
        return _error(f'No se pudo preparar la carga DICOM: {exc}', 500)


@dicom_bp.route('/wado', methods=['GET'])
def wado_uri():
    if request.args.get('requestType') != 'WADO':
        return jsonify({'error': 'requestType debe ser WADO'}), 400
    object_uid = (request.args.get('objectUID') or '').strip()
    if not object_uid:
        return jsonify({'error': 'Falta el objectUID'}), 400

    radiography = Radiografia.query.filter_by(sop_instance_uid=object_uid).first()
    if not radiography:
        radiography = Radiografia.query.filter_by(ruta_archivo=object_uid).first()
    if not radiography:
        return jsonify({'error': 'Archivo DICOM no encontrado'}), 404

    filename = radiography.ruta_archivo
    try:
        filepath = _storage_file_path(filename)
    except ValueError:
        return jsonify({'error': 'Ruta DICOM invalida'}), 400
    if not os.path.isfile(filepath):
        return jsonify({'error': 'Archivo DICOM no encontrado'}), 404
    return send_file(filepath, mimetype='application/dicom', as_attachment=False)
