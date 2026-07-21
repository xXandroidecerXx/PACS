from flask import Blueprint, request, jsonify
from models import db, Usuario

auth_bp = Blueprint('auth', __name__)

@auth_bp.route('/api/login', methods=['POST'])
def login():
    datos = request.json
    usuario_req = datos.get('username')
    contrasena_req = datos.get('password')

    user = Usuario.query.filter_by(username=usuario_req, password=contrasena_req).first()

    if user:
        if hasattr(user, 'estado') and user.estado == False:
            return jsonify({"success": False, "message": "Su cuenta está inactiva. Contacte al administrador."}), 401
            
        medico_id = None
        tecnico_id = None
        if user.rol == 'Medico':
            from models import Medico
            med = Medico.query.filter_by(usuario_id=user.usuario_id).first()
            if med: medico_id = med.medico_id
        elif user.rol == 'Tecnico':
            from models import Tecnico
            tec = Tecnico.query.filter_by(usuario_id=user.usuario_id).first()
            if tec: tecnico_id = tec.tecnico_id

        return jsonify({
            "success": True,
            "user": {
                "id": user.usuario_id,
                "usuario_id": user.usuario_id,
                "medico_id": medico_id,
                "tecnico_id": tecnico_id,
                "username": user.username,
                "nombre": user.nombre,
                "apellido": user.apellido,
                "rol": user.rol,
                "fotoBase64": user.foto if hasattr(user, 'foto') else None
            }
        }), 200
    else:
        return jsonify({"success": False, "message": "Credenciales inválidas"}), 401

@auth_bp.route('/api/usuarios/<int:usuario_id>', methods=['PUT', 'OPTIONS'])
def update_usuario(usuario_id):
    if request.method == 'OPTIONS':
        return '', 200

    data = request.json
    usuario = db.session.get(Usuario, usuario_id)
    
    if not usuario:
        return jsonify({"success": False, "error": "Usuario no encontrado"}), 404

    if 'username' in data and data['username'] != usuario.username:
        existe = Usuario.query.filter_by(username=data['username']).first()
        if existe:
            return jsonify({"success": False, "message": "Este nombre de usuario ya está en uso por otro empleado."}), 400
        usuario.username = data['username']

    try:
        if 'nombre' in data:
            usuario.nombre = data['nombre']
        if 'apellido' in data:
            usuario.apellido = data['apellido']
        if 'fotoBase64' in data:
            usuario.foto = data['fotoBase64']
        if 'password' in data:
            usuario.password = data['password']
            
        db.session.commit()
    except Exception as e:
        db.session.rollback()
        return jsonify({"success": False, "message": "Error manipulando SQL: " + str(e)}), 500
    
    return jsonify({
        "success": True,
        "message": "Perfil acutalizado en Postgres",
        "user": {
            "id": usuario.usuario_id,
            "usuario_id": usuario.usuario_id,
            "username": usuario.username,
            "nombre": usuario.nombre,
            "apellido": usuario.apellido,
            "rol": usuario.rol
        }
    }), 200

@auth_bp.route('/api/usuarios/<int:usuario_id>/estado', methods=['PUT'])
def toggle_estado(usuario_id):
    usuario = db.session.get(Usuario, usuario_id)
    if not usuario: return jsonify({"success": False}), 404
    try:
        usuario.estado = not usuario.estado
        db.session.commit()
        return jsonify({"success": True, "estado": usuario.estado})
    except Exception as e:
        db.session.rollback()
        return jsonify({"success": False, "message": str(e)}), 500
