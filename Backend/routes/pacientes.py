from flask import Blueprint, request, jsonify
from sqlalchemy import and_, func, or_

from models import db, Paciente

pacientes_bp = Blueprint('pacientes', __name__)


def _paciente_json(paciente):
    return {
        "historia": paciente.historia,
        "ci": paciente.ci,
        "nombre": paciente.nombre,
        "apellido": paciente.apellido,
        "fecha_nac": paciente.fecha_nac.isoformat() if paciente.fecha_nac else None,
        "sexo": paciente.sexo,
    }


def _normalizar_ci(valor):
    """Normaliza separadores y mayusculas sin perder ceros ni complementos."""
    return ''.join(
        caracter for caracter in str(valor or '').casefold() if caracter.isalnum()
    )


def _ci_normalizado_sql():
    expresion = func.lower(func.trim(Paciente.ci))
    for separador in (' ', '-', '.', '/', '_'):
        expresion = func.replace(expresion, separador, '')
    return expresion


def _escapar_like(valor):
    return valor.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')

@pacientes_bp.route('/api/pacientes', methods=['POST'])
def create_paciente():
    data = request.json
    
    existe = Paciente.query.filter_by(ci=data.get('ci')).first()
    if existe:
        return jsonify({"success": False, "message": "Ya existe un paciente con esta CI."}), 400

    try:
        nuevo_paciente = Paciente(
            ci=data.get('ci'),
            nombre=data['nombre'],
            apellido=data['apellido'],
            fecha_nac=data['fecha_nac'],
            sexo=data['sexo']
        )
        
        historia_val = data.get('historia')
        if historia_val and str(historia_val).strip() != '':
            nuevo_paciente.historia = int(historia_val)

        db.session.add(nuevo_paciente)
        db.session.commit()
        return jsonify({"success": True, "message": f"Paciente {nuevo_paciente.nombre} registrado exitosamente."}), 201
    except Exception as e:
        db.session.rollback()
        return jsonify({"success": False, "message": "Error al crear paciente: " + str(e)}), 500

@pacientes_bp.route('/api/pacientes', methods=['GET'])
def get_pacientes():
    termino = str(request.args.get('q') or '').strip()
    consulta = Paciente.query

    if termino:
        condiciones = []
        if termino.isdecimal():
            condiciones.append(Paciente.historia == int(termino))

        ci_normalizado = _normalizar_ci(termino)
        if ci_normalizado:
            condiciones.append(_ci_normalizado_sql() == ci_normalizado)

        tokens_nombre = [token for token in termino.split() if token]
        if tokens_nombre:
            condiciones.append(and_(*(
                or_(
                    Paciente.nombre.ilike(
                        f'%{_escapar_like(token)}%', escape='\\'
                    ),
                    Paciente.apellido.ilike(
                        f'%{_escapar_like(token)}%', escape='\\'
                    ),
                )
                for token in tokens_nombre
            )))

        consulta = consulta.filter(or_(*condiciones))

    pacientes = consulta.order_by(
        Paciente.apellido.asc(), Paciente.nombre.asc(), Paciente.historia.asc()
    ).all()
    return jsonify({
        "success": True,
        "pacientes": [_paciente_json(paciente) for paciente in pacientes],
    })

@pacientes_bp.route('/api/pacientes/<int:historia>', methods=['GET', 'PUT', 'DELETE'])
def manage_paciente(historia):
    paciente = db.session.get(Paciente, historia)
    if not paciente: return jsonify({"success": False, "message": "Paciente no encontrado"}), 404

    if request.method == 'GET':
        return jsonify({
            "success": True,
            "paciente": _paciente_json(paciente),
        })

    if request.method == 'DELETE':
        try:
            db.session.delete(paciente)
            db.session.commit()
            return jsonify({"success": True, "message": "Paciente eliminado"})
        except Exception as e:
            db.session.rollback()
            return jsonify({"success": False, "message": "No se puede eliminar, el paciente tiene historial médico."}), 500

    if request.method == 'PUT':
        data = request.json
        try:
            if 'ci' in data and data['ci'] != paciente.ci:
                if Paciente.query.filter_by(ci=data['ci']).first():
                    return jsonify({"success": False, "message": "CI ya existe"}), 400
                paciente.ci = data['ci']
            if 'nombre' in data: paciente.nombre = data['nombre']
            if 'apellido' in data: paciente.apellido = data['apellido']
            if 'fecha_nac' in data: paciente.fecha_nac = data['fecha_nac']
            if 'sexo' in data: paciente.sexo = data['sexo']
            db.session.commit()
            return jsonify({"success": True, "message": "Paciente actualizado"})
        except Exception as e:
            db.session.rollback()
            return jsonify({"success": False, "message": str(e)}), 500
