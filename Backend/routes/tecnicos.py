from flask import Blueprint, request, jsonify
from models import db, Usuario, Tecnico

tecnicos_bp = Blueprint('tecnicos', __name__)

@tecnicos_bp.route('/api/tecnicos', methods=['POST'])
def create_tecnico():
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
            rol='Tecnico'
        )
        db.session.add(nuevo_usuario)
        db.session.flush()

        nuevo_tecnico = Tecnico(usuario_id=nuevo_usuario.usuario_id)
        db.session.add(nuevo_tecnico)
        db.session.commit()
        return jsonify({"success": True, "message": f"Técnico {nuevo_usuario.nombre} registrado exitosamente."}), 201
    except Exception as e:
        db.session.rollback()
        return jsonify({"success": False, "message": "Error al crear técnico: " + str(e)}), 500

@tecnicos_bp.route('/api/tecnicos', methods=['GET'])
def get_tecnicos():
    tecnicos = db.session.query(Tecnico, Usuario).join(Usuario, Tecnico.usuario_id == Usuario.usuario_id).all()
    res = [{"tecnico_id": t.tecnico_id, "usuario_id": u.usuario_id, "username": u.username, "nombre": u.nombre, "apellido": u.apellido, "estado": u.estado} for t, u in tecnicos]
    return jsonify({"success": True, "tecnicos": res})

@tecnicos_bp.route('/api/tecnicos/<int:tecnico_id>', methods=['PUT', 'DELETE'])
def manage_tecnico(tecnico_id):
    tecnico = db.session.get(Tecnico, tecnico_id)
    if not tecnico: return jsonify({"success": False, "message": "Técnico no encontrado"}), 404

    if request.method == 'DELETE':
        try:
            usuario = db.session.get(Usuario, tecnico.usuario_id)
            db.session.delete(usuario)
            db.session.commit()
            return jsonify({"success": True, "message": "Técnico eliminado"})
        except Exception as e:
            db.session.rollback()
            return jsonify({"success": False, "message": str(e)}), 500

    if request.method == 'PUT':
        data = request.json
        try:
            usuario = db.session.get(Usuario, tecnico.usuario_id)
            if 'username' in data and data['username'] != usuario.username:
                if Usuario.query.filter_by(username=data['username']).first():
                    return jsonify({"success": False, "message": "Username ya existe"}), 400
                usuario.username = data['username']
            if 'nombre' in data: usuario.nombre = data['nombre']
            if 'apellido' in data: usuario.apellido = data['apellido']
            if 'password' in data and data['password']: usuario.password = data['password']
            db.session.commit()
            return jsonify({"success": True, "message": "Técnico actualizado"})
        except Exception as e:
            db.session.rollback()
            return jsonify({"success": False, "message": str(e)}), 500
