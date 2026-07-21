from flask import Blueprint, request, jsonify
from models import db, Usuario, Medico

medicos_bp = Blueprint('medicos', __name__)

@medicos_bp.route('/api/medicos', methods=['POST'])
def create_medico():
    data = request.json
    
    existe = Usuario.query.filter_by(username=data.get('username')).first()
    if existe:
        return jsonify({"success": False, "message": "El nombre de usuario ya existe."}), 400

    try:
        nuevo_usuario = Usuario(
            username=data['username'],
            password=data['password'],
            nombre=data['nombre'],
            apellido=data['apellido'],
            rol='Medico'
        )
        db.session.add(nuevo_usuario)
        db.session.flush()

        nuevo_medico = Medico(
            usuario_id=nuevo_usuario.usuario_id,
            consultorio=data.get('consultorio', '')
        )
        db.session.add(nuevo_medico)
        db.session.commit()
        
        return jsonify({
            "success": True, 
            "message": f"Médico {nuevo_usuario.nombre} registrado exitosamente."
        }), 201

    except Exception as e:
        db.session.rollback()
        return jsonify({"success": False, "message": "Error al crear médico: " + str(e)}), 500

@medicos_bp.route('/api/medicos', methods=['GET'])
def get_medicos():
    medicos = db.session.query(Medico, Usuario).join(Usuario, Medico.usuario_id == Usuario.usuario_id).all()
    resultado = []
    for m, u in medicos:
        resultado.append({
            "medico_id": m.medico_id,
            "usuario_id": u.usuario_id,
            "username": u.username,
            "nombre": u.nombre,
            "apellido": u.apellido,
            "consultorio": m.consultorio,
            "estado": u.estado
        })
    return jsonify({"success": True, "medicos": resultado}), 200

@medicos_bp.route('/api/medicos/<int:medico_id>', methods=['PUT', 'DELETE'])
def manage_medico(medico_id):
    medico = db.session.get(Medico, medico_id)
    if not medico: return jsonify({"success": False, "message": "Médico no encontrado"}), 404

    if request.method == 'DELETE':
        try:
            usuario = db.session.get(Usuario, medico.usuario_id)
            db.session.delete(usuario)
            db.session.commit()
            return jsonify({"success": True, "message": "Médico eliminado"})
        except Exception as e:
            db.session.rollback()
            return jsonify({"success": False, "message": str(e)}), 500

    if request.method == 'PUT':
        data = request.json
        try:
            usuario = db.session.get(Usuario, medico.usuario_id)
            if 'username' in data and data['username'] != usuario.username:
                if Usuario.query.filter_by(username=data['username']).first():
                    return jsonify({"success": False, "message": "Username ya existe"}), 400
                usuario.username = data['username']
            if 'nombre' in data: usuario.nombre = data['nombre']
            if 'apellido' in data: usuario.apellido = data['apellido']
            if 'password' in data and data['password']: usuario.password = data['password']
            if 'consultorio' in data: medico.consultorio = data['consultorio']
            db.session.commit()
            return jsonify({"success": True, "message": "Médico actualizado"})
        except Exception as e:
            db.session.rollback()
            return jsonify({"success": False, "message": str(e)}), 500
