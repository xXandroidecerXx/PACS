import json
import math
from datetime import datetime, timezone

from flask import Blueprint, jsonify, request, send_file, url_for
from sqlalchemy import and_, or_, select
from sqlalchemy.exc import IntegrityError

from models import (
    db, Especialista, Estudio, Informe, Medico, OrdenEstudio, Usuario,
)
from report_document import build_informe_docx


informes_bp = Blueprint('informes', __name__)


MAX_HALLAZGOS = 200
MAX_HALLAZGOS_BYTES = 256 * 1024
MAX_INFORME_PAYLOAD_BYTES = MAX_HALLAZGOS_BYTES + 32 * 1024
MAX_JSON_DEPTH = 10
MAX_COLLECTION_ITEMS = 512
MAX_OBJECT_KEYS = 100
MAX_STRING_LENGTH = 10_000
FORBIDDEN_JSON_KEYS = {'__proto__', 'prototype', 'constructor'}
REVISION_STATES = {'Pendiente', 'Terminado', 'Aprobado', 'Observado'}
FINAL_REVISION_STATES = {'Terminado', 'Aprobado'}
MAX_OBSERVACIONES_LENGTH = 5_000
ADMIN_ROLES = {'admin', 'administrador'}


class HallazgosValidationError(ValueError):
    """Payload de anotaciones que no es seguro almacenar o reutilizar."""


def _is_admin(usuario):
    return bool(
        usuario
        and str(usuario.rol or '').strip().casefold() in ADMIN_ROLES
    )


def _usuario_activo(usuario_id):
    usuario = db.session.get(Usuario, usuario_id)
    if not usuario or usuario.estado is False:
        return None
    return usuario


def _especialista_usuario(usuario):
    if not usuario:
        return None
    return Especialista.query.filter_by(usuario_id=usuario.usuario_id).first()


def _medico_usuario(usuario):
    if not usuario:
        return None
    return Medico.query.filter_by(usuario_id=usuario.usuario_id).first()


def _puede_ver_informe(usuario, informe):
    """Autoriza por identidad persistida, nunca por un rol enviado por el cliente."""
    if not usuario or not informe:
        return False
    if _is_admin(usuario):
        return True

    especialista = _especialista_usuario(usuario)
    if especialista and especialista.especialista_id == informe.especialista_id:
        return True

    medico = _medico_usuario(usuario)
    return bool(
        medico
        and informe.estudio
        and informe.estudio.orden
        and informe.estudio.orden.medico_id == medico.medico_id
    )


def _puede_ver_estudio(usuario, estudio):
    if not usuario or not estudio:
        return False
    if _is_admin(usuario):
        return True

    medico = _medico_usuario(usuario)
    if medico and estudio.orden.medico_id == medico.medico_id:
        return True

    especialista = _especialista_usuario(usuario)
    if not especialista:
        return False
    if estudio.informe:
        return estudio.informe.especialista_id == especialista.especialista_id
    return estudio.estado == 'Realizado'


def _medico_solicitante_json(estudio):
    medico = estudio.orden.medico if estudio and estudio.orden else None
    usuario = medico.usuario if medico else None
    if not medico or not usuario:
        return None
    return {
        'medico_id': medico.medico_id,
        'usuario_id': usuario.usuario_id,
        'nombre': f'Dr. {usuario.nombre} {usuario.apellido}',
    }


def _validate_json_value(value, path='hallazgos', depth=0):
    if depth > MAX_JSON_DEPTH:
        raise HallazgosValidationError(
            f'{path} excede la profundidad maxima de {MAX_JSON_DEPTH}'
        )
    if value is None or isinstance(value, (str, bool, int)):
        if isinstance(value, str) and len(value) > MAX_STRING_LENGTH:
            raise HallazgosValidationError(
                f'{path} excede {MAX_STRING_LENGTH} caracteres'
            )
        return
    if isinstance(value, float):
        if not math.isfinite(value):
            raise HallazgosValidationError(
                f'{path} contiene un numero no finito'
            )
        return
    if isinstance(value, list):
        if len(value) > MAX_COLLECTION_ITEMS:
            raise HallazgosValidationError(
                f'{path} excede {MAX_COLLECTION_ITEMS} elementos'
            )
        for index, item in enumerate(value):
            _validate_json_value(item, f'{path}[{index}]', depth + 1)
        return
    if isinstance(value, dict):
        if len(value) > MAX_OBJECT_KEYS:
            raise HallazgosValidationError(
                f'{path} excede {MAX_OBJECT_KEYS} propiedades'
            )
        for key, item in value.items():
            if not isinstance(key, str) or not key or len(key) > 100:
                raise HallazgosValidationError(
                    f'{path} contiene una clave invalida'
                )
            if key in FORBIDDEN_JSON_KEYS:
                raise HallazgosValidationError(
                    f'{path} contiene una clave no permitida'
                )
            _validate_json_value(item, f'{path}.{key}', depth + 1)
        return
    raise HallazgosValidationError(f'{path} contiene un tipo de dato no valido')


def _validated_hallazgos(data, estudio):
    has_hallazgos = 'hallazgos' in data
    has_mediciones = 'mediciones' in data
    if has_hallazgos and has_mediciones:
        if data['hallazgos'] != data['mediciones']:
            raise HallazgosValidationError(
                'hallazgos y mediciones no pueden contener valores diferentes'
            )

    if not has_hallazgos and not has_mediciones:
        return None
    value = data['hallazgos'] if has_hallazgos else data['mediciones']
    if value is None:
        return None
    if not isinstance(value, list):
        raise HallazgosValidationError('hallazgos debe ser una lista JSON')
    if len(value) > MAX_HALLAZGOS:
        raise HallazgosValidationError(
            f'hallazgos admite como maximo {MAX_HALLAZGOS} elementos'
        )

    radiografia_ids = {
        radiografia.radiografia_id for radiografia in estudio.radiografias
    }
    for index, hallazgo in enumerate(value):
        if not isinstance(hallazgo, dict):
            raise HallazgosValidationError(
                f'hallazgos[{index}] debe ser un objeto JSON'
            )
        if not hallazgo:
            raise HallazgosValidationError(
                f'hallazgos[{index}] no puede estar vacio'
            )
        radiografia_id = hallazgo.get('radiografia_id')
        if radiografia_id is not None:
            if (
                isinstance(radiografia_id, bool)
                or not isinstance(radiografia_id, int)
                or radiografia_id <= 0
            ):
                raise HallazgosValidationError(
                    f'hallazgos[{index}].radiografia_id debe ser un entero positivo'
                )
            if radiografia_id not in radiografia_ids:
                raise HallazgosValidationError(
                    f'hallazgos[{index}].radiografia_id no pertenece al estudio'
                )

    _validate_json_value(value)
    try:
        encoded = json.dumps(
            value,
            ensure_ascii=False,
            allow_nan=False,
            separators=(',', ':'),
        ).encode('utf-8')
    except (TypeError, ValueError) as exc:
        raise HallazgosValidationError(
            'hallazgos no contiene JSON valido'
        ) from exc
    if len(encoded) > MAX_HALLAZGOS_BYTES:
        raise HallazgosValidationError(
            f'hallazgos excede {MAX_HALLAZGOS_BYTES // 1024} KiB'
        )
    return value


def _iso(value):
    return value.isoformat() if value else None


def _utc_now():
    """Fecha UTC ingenua, compatible con DateTime en SQLite y PostgreSQL."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _estado_revision(informe):
    if not informe:
        return None
    return informe.estado_revision or 'Pendiente'


def _radiografia_json(radiografia):
    object_uid = radiografia.sop_instance_uid or radiografia.ruta_archivo
    wado_url = url_for(
        'dicom.wado_uri',
        requestType='WADO',
        objectUID=object_uid,
    )
    metadata = {
        'patient_name': radiografia.dicom_patient_name,
        'patient_id': radiografia.dicom_patient_id,
        'birth_date': _iso(radiografia.dicom_birth_date),
        'sex': radiografia.dicom_sex,
        'accession_number': radiografia.accession_number,
        'study_instance_uid': radiografia.study_instance_uid,
        'series_instance_uid': radiografia.series_instance_uid,
        'sop_instance_uid': radiografia.sop_instance_uid,
        'modality': radiografia.modality,
        'study_date': _iso(radiografia.dicom_study_date),
        'original_filename': radiografia.original_filename,
        'file_size': radiografia.file_size,
        'sha256': radiografia.dicom_sha256,
        'proyeccion': radiografia.proyeccion,
    }
    return {
        'radiografia_id': radiografia.radiografia_id,
        'nombre_archivo': radiografia.original_filename or radiografia.ruta_archivo,
        'ruta_archivo': radiografia.ruta_archivo,
        'sop_instance_uid': radiografia.sop_instance_uid,
        'series_instance_uid': radiografia.series_instance_uid,
        'study_instance_uid': radiografia.study_instance_uid,
        'metadata': metadata,
        'wado_url': wado_url,
        'url': wado_url,
    }


def _informe_json(informe):
    if not informe:
        return None
    especialista = informe.especialista
    usuario = especialista.usuario if especialista else None
    medico_revisor = informe.medico_revisor
    usuario_revisor = medico_revisor.usuario if medico_revisor else None
    return {
        'informe_id': informe.informe_id,
        'estudio_id': informe.estudio_id,
        'conclusion': informe.conclusion,
        'hallazgos': informe.hallazgos,
        # Alias temporal para visores que llaman mediciones a la misma
        # estructura. La fuente canonica persistida sigue siendo hallazgos.
        'mediciones': informe.hallazgos,
        'especialista_id': informe.especialista_id,
        'especialista': (
            f'{usuario.nombre} {usuario.apellido}' if usuario else None
        ),
        'estado_revision': _estado_revision(informe),
        'medico_revisor_id': informe.medico_revisor_id,
        'medico_revisor': (
            f'Dr. {usuario_revisor.nombre} {usuario_revisor.apellido}'
            if usuario_revisor else None
        ),
        'observaciones_medico': informe.observaciones_medico,
        'fecha_emision': _iso(informe.fecha_emision),
        'fecha_revision': _iso(informe.fecha_revision),
        'version': informe.version or 1,
        'actualizado_en': _iso(informe.actualizado_en),
    }


def _estudio_json(estudio):
    orden = estudio.orden
    paciente = orden.paciente
    medico = orden.medico
    usuario_medico = medico.usuario if medico else None
    radiografias = [
        _radiografia_json(item)
        for item in sorted(estudio.radiografias, key=lambda item: item.radiografia_id)
    ]
    informe = estudio.informe
    revision = _estado_revision(informe)
    estado_ui = {
        'Pendiente': 'Pendiente de revisión médica',
        'Terminado': 'Terminado por el médico',
        # Los informes aprobados antes de incorporar el nuevo estado siguen
        # siendo resultados finales y se presentan como tales.
        'Aprobado': 'Terminado por el médico',
        'Observado': 'Observado por el médico',
    }.get(revision, 'Pendiente de informe')
    medico_solicitante = _medico_solicitante_json(estudio)
    return {
        'estudio_id': estudio.estudio_id,
        'orden_id': orden.orden_id,
        'paciente': f'{paciente.nombre} {paciente.apellido}',
        'historia': paciente.historia,
        'ci': paciente.ci,
        'paciente_detalle': {
            'historia': paciente.historia,
            'ci': paciente.ci,
            'nombre': paciente.nombre,
            'apellido': paciente.apellido,
            'nombre_completo': f'{paciente.nombre} {paciente.apellido}',
            'fecha_nac': _iso(paciente.fecha_nac),
            'sexo': paciente.sexo,
        },
        'medico': (
            f'Dr. {usuario_medico.nombre} {usuario_medico.apellido}'
            if usuario_medico else None
        ),
        'medico_solicitante_id': (
            medico_solicitante['medico_id'] if medico_solicitante else None
        ),
        'medico_solicitante_usuario_id': (
            medico_solicitante['usuario_id'] if medico_solicitante else None
        ),
        'medico_solicitante': medico_solicitante,
        'tipo_estudio': orden.tipo_estudio,
        'diagnostico': orden.diagnostico_princi,
        'fecha': _iso(estudio.fecha_estudio),
        'fecha_estudio': _iso(estudio.fecha_estudio),
        'estado': estudio.estado,
        'estado_ui': estado_ui,
        'formato': estudio.formato,
        'proyeccion': estudio.proyeccion,
        'descripcion': estudio.descripcion,
        'servicio': estudio.servicio,
        'cantidad_imagenes': len(radiografias),
        'radiografias': radiografias,
        'informe': _informe_json(informe),
    }


@informes_bp.route('/api/estudios/pendientes-informe', methods=['GET'])
def get_estudios_pendientes():
    """Bandeja privada del especialista; un administrador puede auditarla."""
    mode = (request.args.get('estado') or 'pendiente').strip().casefold()
    if mode not in {'pendiente', 'informado', 'terminado', 'observado', 'todos'}:
        return jsonify({
            'success': False,
            'message': (
                'estado debe ser pendiente, informado, terminado, observado o todos'
            ),
        }), 400

    try:
        usuario_id = int(request.args.get('usuario_id', ''))
    except (TypeError, ValueError):
        return jsonify({
            'success': False,
            'message': 'usuario_id es obligatorio y debe ser válido',
        }), 400

    try:
        usuario = _usuario_activo(usuario_id)
        if not usuario:
            return jsonify({
                'success': False,
                'message': 'Usuario no encontrado o inactivo',
            }), 404

        especialista = _especialista_usuario(usuario)
        if not _is_admin(usuario) and not especialista:
            return jsonify({
                'success': False,
                'message': 'Solo una especialista o un administrador puede ver esta bandeja',
            }), 403

        query = Estudio.query
        if not _is_admin(usuario):
            # Los estudios todavía no informados forman la cola compartida. Una
            # vez creado el informe, solo vuelve a aparecer para su autora.
            query = query.filter(or_(
                and_(
                    Estudio.estado == 'Realizado',
                    ~Estudio.informe.has(),
                ),
                Estudio.informe.has(
                    Informe.especialista_id == especialista.especialista_id
                ),
            ))

        if mode == 'pendiente':
            query = query.filter(
                or_(
                    and_(
                        Estudio.estado == 'Realizado',
                        ~Estudio.informe.has(),
                    ),
                    and_(
                        Estudio.estado == 'Observado',
                        Estudio.informe.has(
                            Informe.estado_revision == 'Observado'
                        ),
                    ),
                )
            )
        elif mode in {'informado', 'terminado'}:
            query = query.filter(
                Estudio.informe.has(
                    Informe.estado_revision.in_(FINAL_REVISION_STATES)
                )
            )
        elif mode == 'observado':
            query = query.filter(
                Estudio.informe.has(Informe.estado_revision == 'Observado')
            )
        else:
            query = query.filter(
                or_(
                    Estudio.estado.in_([
                        'Realizado', 'PendienteRevision', 'Observado',
                        'Informado', 'Terminado'
                    ]),
                    Estudio.informe.has(),
                )
            )

        estudios = query.order_by(
            Estudio.fecha_estudio.desc(), Estudio.estudio_id.desc()
        ).all()
        result = [_estudio_json(estudio) for estudio in estudios]
        return jsonify({
            'success': True,
            'estado_filtro': mode,
            'usuario_id': usuario.usuario_id,
            'cantidad': len(result),
            'estudios': result,
        }), 200
    except Exception as exc:
        return jsonify({'success': False, 'message': str(exc)}), 500


@informes_bp.route('/api/estudios/<int:estudio_id>', methods=['GET'])
def get_estudio_detalle(estudio_id):
    try:
        usuario_id = int(request.args.get('usuario_id', ''))
    except (TypeError, ValueError):
        return jsonify({
            'success': False,
            'message': 'usuario_id es obligatorio y debe ser válido',
        }), 400

    usuario = _usuario_activo(usuario_id)
    if not usuario:
        return jsonify({
            'success': False,
            'message': 'Usuario no encontrado o inactivo',
        }), 404
    estudio = db.session.get(Estudio, estudio_id)
    if not estudio:
        return jsonify({'success': False, 'message': 'Estudio no encontrado'}), 404
    if not _puede_ver_estudio(usuario, estudio):
        return jsonify({
            'success': False,
            'message': 'No tiene permiso para ver este estudio o su informe',
        }), 403
    return jsonify({'success': True, 'estudio': _estudio_json(estudio)}), 200


@informes_bp.route('/api/informes', methods=['POST'])
def create_informe():
    if (
        request.content_length is not None
        and request.content_length > MAX_INFORME_PAYLOAD_BYTES
    ):
        return jsonify({
            'success': False,
            'message': 'El cuerpo del informe excede el tamano permitido',
            'field': 'hallazgos',
        }), 413
    try:
        data = request.get_json(silent=True)
    except (RecursionError, ValueError):
        data = None
    if not isinstance(data, dict):
        return jsonify({
            'success': False,
            'message': 'El cuerpo debe ser un objeto JSON',
        }), 400
    try:
        estudio_id = int(data.get('estudio_id', ''))
        usuario_id = int(data.get('usuario_id', ''))
    except (TypeError, ValueError):
        return jsonify({
            'success': False,
            'message': 'Faltan estudio_id o usuario_id validos',
        }), 400

    conclusion = str(data.get('conclusion') or '').strip()
    if not conclusion:
        return jsonify({'success': False, 'message': 'La conclusion es obligatoria'}), 400
    if len(conclusion) > 10_000:
        return jsonify({
            'success': False,
            'message': 'La conclusion no puede exceder 10000 caracteres',
        }), 400

    try:
        usuario = _usuario_activo(usuario_id)
        especialista = _especialista_usuario(usuario)
        if not especialista:
            return jsonify({
                'success': False,
                'message': 'Especialista no encontrada o inactiva',
            }), 404

        estudio = db.session.execute(
            select(Estudio)
            .where(Estudio.estudio_id == estudio_id)
            .with_for_update()
        ).scalar_one_or_none()
        if not estudio:
            db.session.rollback()
            return jsonify({'success': False, 'message': 'Estudio no encontrado'}), 404

        informe_existente = Informe.query.filter_by(estudio_id=estudio_id).first()
        if informe_existente:
            db.session.rollback()
            return jsonify({
                'success': False,
                'message': 'Este estudio ya tiene un informe',
            }), 409
        if estudio.estado != 'Realizado':
            db.session.rollback()
            return jsonify({
                'success': False,
                'message': f'El estudio no esta pendiente de informe (estado: {estudio.estado})',
            }), 409
        if not estudio.radiografias:
            db.session.rollback()
            return jsonify({
                'success': False,
                'message': 'El estudio no contiene imagenes DICOM',
            }), 409

        try:
            hallazgos = _validated_hallazgos(data, estudio)
        except HallazgosValidationError as exc:
            db.session.rollback()
            return jsonify({
                'success': False,
                'message': str(exc),
                'field': 'hallazgos',
            }), 400

        nuevo_informe = Informe(
            estudio_id=estudio.estudio_id,
            especialista_id=especialista.especialista_id,
            conclusion=conclusion,
            hallazgos=hallazgos,
            estado_revision='Pendiente',
            version=1,
            fecha_emision=_utc_now(),
            actualizado_en=_utc_now(),
        )
        db.session.add(nuevo_informe)
        estudio.estado = 'PendienteRevision'
        estudio.especialista_id = especialista.especialista_id
        db.session.commit()
        return jsonify({
            'success': True,
            'message': 'Informe enviado a revisión médica',
            'informe_id': nuevo_informe.informe_id,
            'estudio_id': estudio.estudio_id,
            'hallazgos': nuevo_informe.hallazgos,
            'mediciones': nuevo_informe.hallazgos,
            'informe': _informe_json(nuevo_informe),
            # El destinatario siempre se deriva de la orden persistida. El
            # cliente no puede seleccionar ni sustituir al médico revisor.
            'destinatario_medico': _medico_solicitante_json(estudio),
        }), 201
    except IntegrityError:
        db.session.rollback()
        return jsonify({
            'success': False,
            'message': 'Este estudio ya tiene un informe',
        }), 409
    except Exception as exc:
        db.session.rollback()
        return jsonify({'success': False, 'message': str(exc)}), 500


def _informe_para_medico_json(informe):
    result = _informe_json(informe)
    estudio = _estudio_json(informe.estudio)
    result.update({
        'orden_id': estudio['orden_id'],
        'estado_ui': estudio['estado_ui'],
        'paciente': estudio['paciente'],
        'historia': estudio['historia'],
        'ci': estudio['ci'],
        'medico': estudio['medico'],
        'tipo_estudio': estudio['tipo_estudio'],
        'diagnostico': estudio['diagnostico'],
        'fecha_estudio': estudio['fecha_estudio'],
        'estudio': estudio,
    })
    return result


@informes_bp.route('/api/informes/<int:informe_id>', methods=['GET'])
def get_informe_detalle(informe_id):
    """Detalle privado para autora, médico solicitante o administrador."""
    try:
        usuario_id = int(request.args.get('usuario_id', ''))
    except (TypeError, ValueError):
        return jsonify({
            'success': False,
            'message': 'usuario_id es obligatorio y debe ser válido',
        }), 400

    usuario = _usuario_activo(usuario_id)
    if not usuario:
        return jsonify({
            'success': False,
            'message': 'Usuario no encontrado o inactivo',
        }), 404
    informe = db.session.get(Informe, informe_id)
    if not informe:
        return jsonify({'success': False, 'message': 'Informe no encontrado'}), 404
    if not _puede_ver_informe(usuario, informe):
        return jsonify({
            'success': False,
            'message': 'No tiene permiso para ver este informe',
        }), 403
    return jsonify({
        'success': True,
        'informe': _informe_para_medico_json(informe),
    }), 200


@informes_bp.route('/api/admin/informes', methods=['GET'])
def get_informes_admin():
    """Auditoría global de informes, restringida al rol Admin persistido."""
    mode = (request.args.get('estado') or 'todos').strip().casefold()
    states_by_mode = {
        'pendiente': {'Pendiente'},
        # "aprobado" se conserva como alias de consulta para clientes
        # anteriores; ambos filtros incluyen las filas Aprobado historicas.
        'aprobado': FINAL_REVISION_STATES,
        'terminado': FINAL_REVISION_STATES,
        'observado': {'Observado'},
        'todos': None,
    }
    if mode not in states_by_mode:
        return jsonify({
            'success': False,
            'message': (
                'estado debe ser pendiente, terminado, aprobado, observado o todos'
            ),
        }), 400
    try:
        usuario_id = int(request.args.get('usuario_id', ''))
    except (TypeError, ValueError):
        return jsonify({
            'success': False,
            'message': 'usuario_id es obligatorio y debe ser válido',
        }), 400

    usuario = _usuario_activo(usuario_id)
    if not usuario:
        return jsonify({
            'success': False,
            'message': 'Usuario no encontrado o inactivo',
        }), 404
    if not _is_admin(usuario):
        return jsonify({
            'success': False,
            'message': 'Se requiere rol de administrador',
        }), 403
    
    query = Informe.query
    states = states_by_mode[mode]
    if states:
        query = query.filter(Informe.estado_revision.in_(states))
    informes = query.order_by(
        Informe.actualizado_en.desc(), Informe.informe_id.desc()
    ).all()
    result = [_informe_para_medico_json(informe) for informe in informes]
    return jsonify({
        'success': True,
        'estado_filtro': mode,
        'cantidad': len(result),
        'informes': result,
    }), 200


@informes_bp.route('/api/admin/informes/<int:informe_id>', methods=['PUT', 'PATCH'])
def editar_informe_admin(informe_id):
    """Edición administrativa que siempre exige una nueva revisión médica."""
    if (
        request.content_length is not None
        and request.content_length > MAX_INFORME_PAYLOAD_BYTES
    ):
        return jsonify({
            'success': False,
            'message': 'El cuerpo del informe excede el tamaño permitido',
            'field': 'hallazgos',
        }), 413
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({
            'success': False,
            'message': 'El cuerpo debe ser un objeto JSON',
        }), 400
    try:
        usuario_id = int(data.get('usuario_id', ''))
    except (TypeError, ValueError):
        return jsonify({
            'success': False,
            'message': 'usuario_id es obligatorio y debe ser válido',
        }), 400

    usuario = _usuario_activo(usuario_id)
    if not usuario:
        return jsonify({
            'success': False,
            'message': 'Usuario no encontrado o inactivo',
        }), 404
    if not _is_admin(usuario):
        return jsonify({
            'success': False,
            'message': 'Se requiere rol de administrador',
        }), 403

    has_conclusion = 'conclusion' in data
    has_hallazgos = 'hallazgos' in data or 'mediciones' in data
    if not has_conclusion and not has_hallazgos:
        return jsonify({
            'success': False,
            'message': 'Debe enviar conclusion o hallazgos para modificar',
        }), 400

    try:
        informe = db.session.execute(
            select(Informe)
            .where(Informe.informe_id == informe_id)
            .with_for_update()
        ).scalar_one_or_none()
        if not informe:
            db.session.rollback()
            return jsonify({
                'success': False,
                'message': 'Informe no encontrado',
            }), 404

        if has_conclusion:
            conclusion = str(data.get('conclusion') or '').strip()
            if not conclusion:
                db.session.rollback()
                return jsonify({
                    'success': False,
                    'message': 'La conclusión es obligatoria',
                    'field': 'conclusion',
                }), 400
            if len(conclusion) > 10_000:
                db.session.rollback()
                return jsonify({
                    'success': False,
                    'message': 'La conclusión no puede exceder 10000 caracteres',
                    'field': 'conclusion',
                }), 400
            informe.conclusion = conclusion

        if has_hallazgos:
            try:
                informe.hallazgos = _validated_hallazgos(data, informe.estudio)
            except HallazgosValidationError as exc:
                db.session.rollback()
                return jsonify({
                    'success': False,
                    'message': str(exc),
                    'field': 'hallazgos',
                }), 400

        # El administrador puede corregir, pero no aprobar. Cualquier cambio
        # invalida la firma clínica y regresa al médico original de la orden.
        informe.estado_revision = 'Pendiente'
        informe.medico_revisor_id = None
        informe.observaciones_medico = None
        informe.fecha_revision = None
        informe.version = (informe.version or 1) + 1
        informe.actualizado_en = _utc_now()
        informe.estudio.estado = 'PendienteRevision'
        db.session.commit()
        return jsonify({
            'success': True,
            'message': 'Informe actualizado; requiere nueva aprobación del médico solicitante',
            'informe': _informe_para_medico_json(informe),
            'destinatario_medico': _medico_solicitante_json(informe.estudio),
        }), 200
    except Exception as exc:
        db.session.rollback()
        return jsonify({'success': False, 'message': str(exc)}), 500


@informes_bp.route('/api/admin/informes/<int:informe_id>', methods=['DELETE'])
def eliminar_informe_admin(informe_id):
    """Elimina un informe y devuelve el estudio a la cola de especialistas."""
    try:
        usuario_id = int(request.args.get('usuario_id', ''))
    except (TypeError, ValueError):
        return jsonify({
            'success': False,
            'message': 'usuario_id es obligatorio y debe ser válido',
        }), 400

    usuario = _usuario_activo(usuario_id)
    if not usuario:
        return jsonify({
            'success': False,
            'message': 'Usuario no encontrado o inactivo',
        }), 404
    if not _is_admin(usuario):
        return jsonify({
            'success': False,
            'message': 'Se requiere rol de administrador',
        }), 403

    try:
        informe = db.session.execute(
            select(Informe)
            .where(Informe.informe_id == informe_id)
            .with_for_update()
        ).scalar_one_or_none()
        if not informe:
            db.session.rollback()
            return jsonify({
                'success': False,
                'message': 'Informe no encontrado',
            }), 404

        estudio = informe.estudio
        estudio_id = estudio.estudio_id
        estudio.estado = 'Realizado'
        estudio.especialista_id = None
        db.session.delete(informe)
        db.session.commit()
        return jsonify({
            'success': True,
            'message': 'Informe eliminado; el estudio volvió a la cola de informes',
            'informe_id': informe_id,
            'estudio_id': estudio_id,
            'estado_estudio': 'Realizado',
        }), 200
    except Exception as exc:
        db.session.rollback()
        return jsonify({'success': False, 'message': str(exc)}), 500


@informes_bp.route('/api/medicos/<int:usuario_id>/informes', methods=['GET'])
@informes_bp.route('/api/informes/medico/<int:usuario_id>', methods=['GET'])
def get_informes_medico(usuario_id):
    """Bandeja de informes del medico que solicito cada estudio."""
    # Por defecto se devuelve la bandeja completa; el cliente mantiene sus
    # contadores y filtros locales mientras la sincroniza periódicamente.
    mode = (request.args.get('estado') or 'todos').strip().casefold()
    states_by_mode = {
        'pendiente': {'Pendiente'},
        'aprobado': FINAL_REVISION_STATES,
        'terminado': FINAL_REVISION_STATES,
        'observado': {'Observado'},
        'todos': None,
    }
    if mode not in states_by_mode:
        return jsonify({
            'success': False,
            'message': (
                'estado debe ser pendiente, terminado, aprobado, observado o todos'
            ),
        }), 400

    try:
        usuario = _usuario_activo(usuario_id)
        medico = _medico_usuario(usuario)
        if not medico:
            return jsonify({
                'success': False,
                'message': 'Médico no encontrado o inactivo',
            }), 404

        query = (
            Informe.query
            .join(Estudio, Informe.estudio_id == Estudio.estudio_id)
            .join(OrdenEstudio, Estudio.orden_id == OrdenEstudio.orden_id)
            .filter(OrdenEstudio.medico_id == medico.medico_id)
        )
        states = states_by_mode[mode]
        if states:
            query = query.filter(Informe.estado_revision.in_(states))
        informes = query.order_by(
            Informe.actualizado_en.desc(), Informe.informe_id.desc()
        ).all()
        result = [_informe_para_medico_json(informe) for informe in informes]
        return jsonify({
            'success': True,
            'estado_filtro': mode,
            'cantidad': len(result),
            'informes': result,
        }), 200
    except Exception as exc:
        return jsonify({'success': False, 'message': str(exc)}), 500


@informes_bp.route(
    '/api/informes/<int:informe_id>/edicion-medica', methods=['PATCH']
)
def editar_informe_medico(informe_id):
    """Guarda un borrador del medico solicitante sin finalizar el informe."""
    if (
        request.content_length is not None
        and request.content_length > MAX_INFORME_PAYLOAD_BYTES
    ):
        return jsonify({
            'success': False,
            'message': 'El cuerpo del informe excede el tamano permitido',
            'field': 'hallazgos',
        }), 413

    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({
            'success': False,
            'message': 'El cuerpo debe ser un objeto JSON',
        }), 400
    try:
        usuario_id = int(data.get('usuario_id', ''))
    except (TypeError, ValueError):
        return jsonify({
            'success': False,
            'message': 'usuario_id no es valido',
        }), 400

    has_conclusion = 'conclusion' in data
    has_hallazgos = 'hallazgos' in data or 'mediciones' in data
    if not has_conclusion and not has_hallazgos:
        return jsonify({
            'success': False,
            'message': 'Debe enviar conclusion o hallazgos para modificar',
        }), 400

    conclusion = None
    if has_conclusion:
        conclusion = str(data.get('conclusion') or '').strip()
        if not conclusion:
            return jsonify({
                'success': False,
                'message': 'La conclusion es obligatoria',
                'field': 'conclusion',
            }), 400
        if len(conclusion) > 10_000:
            return jsonify({
                'success': False,
                'message': 'La conclusion no puede exceder 10000 caracteres',
                'field': 'conclusion',
            }), 400

    try:
        usuario = _usuario_activo(usuario_id)
        medico = _medico_usuario(usuario)
        if not medico:
            return jsonify({
                'success': False,
                'message': 'Medico no encontrado o inactivo',
            }), 404

        informe = db.session.execute(
            select(Informe)
            .where(Informe.informe_id == informe_id)
            .with_for_update()
        ).scalar_one_or_none()
        if not informe:
            db.session.rollback()
            return jsonify({
                'success': False,
                'message': 'Informe no encontrado',
            }), 404
        if informe.estudio.orden.medico_id != medico.medico_id:
            db.session.rollback()
            return jsonify({
                'success': False,
                'message': 'No puede editar un informe solicitado por otro medico',
            }), 403
        if _estado_revision(informe) != 'Pendiente':
            db.session.rollback()
            return jsonify({
                'success': False,
                'message': (
                    'Solo se puede editar un informe pendiente de finalizacion '
                    f'(estado: {_estado_revision(informe)})'
                ),
            }), 409

        if conclusion is not None:
            informe.conclusion = conclusion
        if has_hallazgos:
            try:
                informe.hallazgos = _validated_hallazgos(data, informe.estudio)
            except HallazgosValidationError as exc:
                db.session.rollback()
                return jsonify({
                    'success': False,
                    'message': str(exc),
                    'field': 'hallazgos',
                }), 400

        informe.version = (informe.version or 1) + 1
        informe.actualizado_en = _utc_now()
        informe.estudio.estado = 'PendienteRevision'
        db.session.commit()
        return jsonify({
            'success': True,
            'message': 'Borrador medico guardado; el informe sigue pendiente',
            'informe': _informe_para_medico_json(informe),
            'estudio': _estudio_json(informe.estudio),
        }), 200
    except Exception as exc:
        db.session.rollback()
        return jsonify({'success': False, 'message': str(exc)}), 500


@informes_bp.route('/api/informes/<int:informe_id>/revision', methods=['PATCH'])
def revisar_informe(informe_id):
    """Termina u observa un informe, solo por el medico solicitante."""
    if (
        request.content_length is not None
        and request.content_length > MAX_INFORME_PAYLOAD_BYTES
    ):
        return jsonify({
            'success': False,
            'message': 'El cuerpo de la revision excede el tamano permitido',
        }), 413
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({
            'success': False,
            'message': 'El cuerpo debe ser un objeto JSON',
        }), 400
    try:
        usuario_id = int(data.get('usuario_id', ''))
    except (TypeError, ValueError):
        return jsonify({
            'success': False,
            'message': 'usuario_id no es válido',
        }), 400

    decision = str(data.get('decision') or '').strip().casefold()
    decision_map = {
        'terminar': 'Terminado',
        'terminado': 'Terminado',
        # Alias compatibles con clientes anteriores. Toda nueva decision final
        # se persiste con el estado canonico Terminado.
        'aprobar': 'Terminado',
        'aprobado': 'Terminado',
        'observar': 'Observado',
        'observado': 'Observado',
        'devolver': 'Observado',
        'rechazar': 'Observado',
    }
    next_state = decision_map.get(decision)
    if not next_state:
        return jsonify({
            'success': False,
            'message': 'decision debe ser terminar u observar',
        }), 400

    revision_conclusion = None
    if 'conclusion' in data:
        revision_conclusion = str(data.get('conclusion') or '').strip()
        if not revision_conclusion:
            return jsonify({
                'success': False,
                'message': 'La conclusion es obligatoria',
                'field': 'conclusion',
            }), 400

        if len(revision_conclusion) > 10_000:
            return jsonify({
                'success': False,
                'message': 'La conclusion no puede exceder 10000 caracteres',
                'field': 'conclusion',
            }), 400

    has_hallazgos = 'hallazgos' in data or 'mediciones' in data

    observaciones = str(data.get('observaciones') or '').strip()
    if next_state == 'Observado' and not observaciones:
        return jsonify({
            'success': False,
            'message': 'Debe indicar las observaciones para devolver el informe',
            'field': 'observaciones',
        }), 400
    if len(observaciones) > MAX_OBSERVACIONES_LENGTH:
        return jsonify({
            'success': False,
            'message': (
                f'Las observaciones no pueden exceder '
                f'{MAX_OBSERVACIONES_LENGTH} caracteres'
            ),
            'field': 'observaciones',
        }), 400

    try:
        usuario = _usuario_activo(usuario_id)
        medico = _medico_usuario(usuario)
        if not medico:
            return jsonify({
                'success': False,
                'message': 'Médico no encontrado o inactivo',
            }), 404

        informe = db.session.execute(
            select(Informe)
            .where(Informe.informe_id == informe_id)
            .with_for_update()
        ).scalar_one_or_none()
        if not informe:
            db.session.rollback()
            return jsonify({
                'success': False,
                'message': 'Informe no encontrado',
            }), 404
        if informe.estudio.orden.medico_id != medico.medico_id:
            db.session.rollback()
            return jsonify({
                'success': False,
                'message': 'No puede revisar un informe solicitado por otro médico',
            }), 403
        if _estado_revision(informe) != 'Pendiente':
            db.session.rollback()
            return jsonify({
                'success': False,
                'message': (
                    'El informe ya fue revisado o espera correcciones '
                    f'(estado: {_estado_revision(informe)})'
                ),
            }), 409

        revision_hallazgos = informe.hallazgos
        if has_hallazgos:
            try:
                revision_hallazgos = _validated_hallazgos(data, informe.estudio)
            except HallazgosValidationError as exc:
                db.session.rollback()
                return jsonify({
                    'success': False,
                    'message': str(exc),
                    'field': 'hallazgos',
                }), 400

        now = _utc_now()
        content_changed = False
        if revision_conclusion is not None and revision_conclusion != informe.conclusion:
            informe.conclusion = revision_conclusion
            content_changed = True
        if has_hallazgos and revision_hallazgos != informe.hallazgos:
            informe.hallazgos = revision_hallazgos
            content_changed = True
        if content_changed:
            informe.version = (informe.version or 1) + 1
        informe.estado_revision = next_state
        informe.medico_revisor_id = medico.medico_id
        # La finalizacion posterior a una correccion no borra la observacion que
        # motivo la nueva version; asi la especialista conserva el contexto.
        if next_state == 'Observado' or observaciones:
            informe.observaciones_medico = observaciones
        informe.fecha_revision = now
        informe.actualizado_en = now
        informe.estudio.estado = (
            'Terminado' if next_state == 'Terminado' else 'Observado'
        )
        db.session.commit()
        return jsonify({
            'success': True,
            'message': (
                'Informe terminado correctamente'
                if next_state == 'Terminado'
                else 'Informe devuelto a la especialista con observaciones'
            ),
            'informe': _informe_json(informe),
            'estudio': _estudio_json(informe.estudio),
        }), 200
    except Exception as exc:
        db.session.rollback()
        return jsonify({'success': False, 'message': str(exc)}), 500


@informes_bp.route('/api/informes/<int:informe_id>', methods=['PUT'])
def reenviar_informe(informe_id):
    """Actualiza y reenvia un informe observado por su especialista autora."""
    if (
        request.content_length is not None
        and request.content_length > MAX_INFORME_PAYLOAD_BYTES
    ):
        return jsonify({
            'success': False,
            'message': 'El cuerpo del informe excede el tamaño permitido',
            'field': 'hallazgos',
        }), 413
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({
            'success': False,
            'message': 'El cuerpo debe ser un objeto JSON',
        }), 400
    try:
        usuario_id = int(data.get('usuario_id', ''))
    except (TypeError, ValueError):
        return jsonify({
            'success': False,
            'message': 'usuario_id no es válido',
        }), 400

    conclusion = str(data.get('conclusion') or '').strip()
    if not conclusion:
        return jsonify({
            'success': False,
            'message': 'La conclusión es obligatoria',
        }), 400
    if len(conclusion) > 10_000:
        return jsonify({
            'success': False,
            'message': 'La conclusión no puede exceder 10000 caracteres',
        }), 400

    try:
        usuario = _usuario_activo(usuario_id)
        especialista = _especialista_usuario(usuario)
        if not especialista:
            return jsonify({
                'success': False,
                'message': 'Especialista no encontrada o inactiva',
            }), 404
        informe = db.session.execute(
            select(Informe)
            .where(Informe.informe_id == informe_id)
            .with_for_update()
        ).scalar_one_or_none()
        if not informe:
            db.session.rollback()
            return jsonify({
                'success': False,
                'message': 'Informe no encontrado',
            }), 404
        if informe.especialista_id != especialista.especialista_id:
            db.session.rollback()
            return jsonify({
                'success': False,
                'message': 'Solo la especialista autora puede modificar el informe',
            }), 403
        if _estado_revision(informe) != 'Observado':
            db.session.rollback()
            return jsonify({
                'success': False,
                'message': (
                    'Solo se puede modificar un informe observado '
                    f'(estado: {_estado_revision(informe)})'
                ),
            }), 409

        if 'hallazgos' in data or 'mediciones' in data:
            try:
                hallazgos = _validated_hallazgos(data, informe.estudio)
            except HallazgosValidationError as exc:
                db.session.rollback()
                return jsonify({
                    'success': False,
                    'message': str(exc),
                    'field': 'hallazgos',
                }), 400
            informe.hallazgos = hallazgos

        informe.conclusion = conclusion
        informe.estado_revision = 'Pendiente'
        informe.version = (informe.version or 1) + 1
        informe.actualizado_en = _utc_now()
        informe.estudio.estado = 'PendienteRevision'
        db.session.commit()
        return jsonify({
            'success': True,
            'message': 'Informe corregido y reenviado a revisión médica',
            'informe': _informe_json(informe),
            'estudio': _estudio_json(informe.estudio),
        }), 200
    except Exception as exc:
        db.session.rollback()
        return jsonify({'success': False, 'message': str(exc)}), 500


@informes_bp.route('/api/informes/<int:informe_id>/word', methods=['GET'])
def descargar_informe_word(informe_id):
    """Genera el DOCX con la version persistida y controla su propietario."""
    try:
        usuario_id = int(request.args.get('usuario_id', ''))
    except (TypeError, ValueError):
        return jsonify({
            'success': False,
            'message': 'usuario_id no es válido',
        }), 400

    try:
        informe = db.session.get(Informe, informe_id)
        if not informe:
            return jsonify({
                'success': False,
                'message': 'Informe no encontrado',
            }), 404

        usuario = _usuario_activo(usuario_id)
        if not usuario:
            return jsonify({
                'success': False,
                'message': 'Usuario no encontrado o inactivo',
            }), 404
        especialista = _especialista_usuario(usuario)
        medico = _medico_usuario(usuario)
        es_autora = bool(
            especialista
            and especialista.especialista_id == informe.especialista_id
        )
        es_medico_solicitante = bool(
            medico
            and medico.medico_id == informe.estudio.orden.medico_id
        )
        if not es_autora and not es_medico_solicitante and not _is_admin(usuario):
            return jsonify({
                'success': False,
                'message': 'No tiene permiso para descargar este informe',
            }), 403

        paciente = informe.estudio.orden.paciente
        safe_patient = ''.join(
            character if character.isalnum() else '-'
            for character in f'{paciente.nombre}-{paciente.apellido}'
        ).strip('-').lower() or 'paciente'
        buffer = build_informe_docx(informe)
        return send_file(
            buffer,
            mimetype=(
                'application/vnd.openxmlformats-officedocument.'
                'wordprocessingml.document'
            ),
            as_attachment=True,
            download_name=f'informe-{informe.informe_id}-{safe_patient}.docx',
            max_age=0,
        )
    except Exception as exc:
        return jsonify({
            'success': False,
            'message': f'No se pudo generar el informe Word: {exc}',
        }), 500
