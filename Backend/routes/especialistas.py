from flask import Blueprint, request, jsonify
from models import db, Usuario, Especialista

especialistas_bp = Blueprint('especialistas', __name__)

@especialistas_bp.route('/api/especialistas', methods=['POST'])
def create_especialista():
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
            rol='Especialista'
        )
        db.session.add(nuevo_usuario)
        db.session.flush()

        nuevo_especialista = Especialista(
            usuario_id=nuevo_usuario.usuario_id,
            especialidad=data.get('especialidad', '')
        )
        db.session.add(nuevo_especialista)
        db.session.commit()
        
        return jsonify({
            "success": True, 
            "message": f"Especialista {nuevo_usuario.nombre} registrado exitosamente."
        }), 201

    except Exception as e:
        db.session.rollback()
        return jsonify({"success": False, "message": "Error al crear especialista: " + str(e)}), 500

@especialistas_bp.route('/api/especialistas', methods=['GET'])
def get_especialistas():
    especialistas = db.session.query(Especialista, Usuario).join(Usuario, Especialista.usuario_id == Usuario.usuario_id).all()
    resultado = []
    for m, u in especialistas:
        resultado.append({
            "especialista_id": m.especialista_id,
            "usuario_id": u.usuario_id,
            "username": u.username,
            "nombre": u.nombre,
            "apellido": u.apellido,
            "especialidad": m.especialidad,
            "estado": u.estado
        })
    return jsonify({"success": True, "especialistas": resultado}), 200

@especialistas_bp.route('/api/especialistas/<int:especialista_id>', methods=['PUT', 'DELETE'])
def manage_especialista(especialista_id):
    especialista = db.session.get(Especialista, especialista_id)
    if not especialista: return jsonify({"success": False, "message": "Especialista no encontrado"}), 404

    if request.method == 'DELETE':
        try:
            usuario = db.session.get(Usuario, especialista.usuario_id)
            db.session.delete(usuario)
            db.session.commit()
            return jsonify({"success": True, "message": "Especialista eliminado"})
        except Exception as e:
            db.session.rollback()
            return jsonify({"success": False, "message": str(e)}), 500

    if request.method == 'PUT':
        data = request.json
        try:
            usuario = db.session.get(Usuario, especialista.usuario_id)
            if 'username' in data and data['username'] != usuario.username:
                if Usuario.query.filter_by(username=data['username']).first():
                    return jsonify({"success": False, "message": "Username ya existe"}), 400
                usuario.username = data['username']
            if 'nombre' in data: usuario.nombre = data['nombre']
            if 'apellido' in data: usuario.apellido = data['apellido']
            if 'password' in data and data['password']: usuario.password = data['password']
            if 'especialidad' in data: especialista.especialidad = data['especialidad']
            db.session.commit()
            return jsonify({"success": True, "message": "Especialista actualizado"})
        except Exception as e:
            db.session.rollback()
            return jsonify({"success": False, "message": str(e)}), 500
