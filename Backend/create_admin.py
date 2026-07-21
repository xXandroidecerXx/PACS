from run import app
from models import db, Usuario

def crear_admin():
    with app.app_context():
        # Verificamos si ya existe el usuario 'admin'
        admin_existente = Usuario.query.filter_by(username='admin').first()
        
        if admin_existente:
            print("El administrador ya existe en la base de datos.")
            return

        # Creamos el nuevo usuario administrador
        nuevo_admin = Usuario(
            username='admin',
            password='123', # IMPORTANTE: En el futuro deberíamos encriptar esto (hashing)
            nombre='Super',
            apellido='Administrador',
            rol='Admin'
        )

        # Añadimos y guardamos en la base de datos
        db.session.add(nuevo_admin)
        db.session.commit()
        
        print("✅ Administrador creado exitosamente!")
        print("👤 Usuario: admin")
        print("🔑 Contraseña: 123")
        print("🏷️ Rol: Admin")

if __name__ == '__main__':
    crear_admin()
