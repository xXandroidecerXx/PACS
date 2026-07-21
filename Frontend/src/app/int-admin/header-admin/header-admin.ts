import { Component, OnInit, ChangeDetectorRef, NgZone, Output, EventEmitter } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';

@Component({
  selector: 'app-header-admin',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './header-admin.html',
  styleUrl: './header-admin.scss'
})
export class HeaderAdmin implements OnInit {
  @Output() readonly menuToggle = new EventEmitter<void>();

  nombreUsuario: string = 'Admin';
  rolUsuario: string = 'Administrador';
  fotoPerfil: string | null = null;

  showProfileModal = false;
  showSuccess = false;
  isSaving = false;

  // Variables para la edición de datos
  editUsername: string = '';
  editNombre: string = '';
  editApellido: string = '';
  editPassword: string = '';

  constructor(private router: Router, private http: HttpClient, private cdr: ChangeDetectorRef, private zone: NgZone) { }

  ngOnInit() {
    this.cargarDatos();
  }

  cargarDatos() {
    const usuarioStr = localStorage.getItem('usuario');
    if (usuarioStr) {
      const user = JSON.parse(usuarioStr);
      this.nombreUsuario = user.nombre + ' ' + user.apellido;
      this.rolUsuario = user.rol;
      this.editUsername = user.username;
      this.editNombre = user.nombre;
      this.editApellido = user.apellido;
      if (user.fotoBase64) {
        this.fotoPerfil = user.fotoBase64;
      }
    }
  }

  logout() {
    localStorage.removeItem('usuario');
    this.router.navigate(['/login']);
  }

  openProfileModal() {
    this.showProfileModal = true;
    this.showSuccess = false;
    this.isSaving = false;
  }

  closeProfileModal() {
    this.showProfileModal = false;
    this.showSuccess = false;
    this.isSaving = false;
  }

  onFileSelected(event: any) {
    const file = event.target.files[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (e: any) => {
        this.fotoPerfil = e.target.result;
      };
      reader.readAsDataURL(file);
    }
  }

  saveProfile() {
    const usuarioStr = localStorage.getItem('usuario');
    if (usuarioStr) {
      const user = JSON.parse(usuarioStr);
      const payload: any = {
        username: this.editUsername,
        nombre: this.editNombre,
        apellido: this.editApellido,
        fotoBase64: this.fotoPerfil
      };

      if (this.editPassword && this.editPassword.trim() !== '') {
        payload.password = this.editPassword;
      }
      this.isSaving = true;

      // Mandar datos verdaderos a Postgres mediante tu servidor de Python
      this.http.put<any>(`https://api.varnetta.com/api/usuarios/${user.id}`, payload).subscribe({
        next: (response) => {
          this.zone.run(() => {
            this.isSaving = false;

            if (!this.showProfileModal) return;

            const userUpdated = response.user;
            if (this.fotoPerfil) {
              userUpdated.fotoBase64 = this.fotoPerfil;
            }

            try {
              localStorage.setItem('usuario', JSON.stringify(userUpdated));
              this.cargarDatos();
            } catch (errorMemoria) {
              console.error('La imagen insertada superó la memoria caché de Angular.');
            }

            this.editPassword = '';

            this.showSuccess = true;
            this.cdr.detectChanges();
            setTimeout(() => {
              this.zone.run(() => {
                this.closeProfileModal();
                this.cdr.detectChanges();
              });
            }, 2000);
          });
        },
        error: (err) => {
          this.zone.run(() => {
            this.isSaving = false;
            this.cdr.detectChanges();
            console.error(err);
            if (err.status === 400 && err.error?.message) {
              alert('Atención: ' + err.error.message);
            } else if (err.error && err.error.message) {
              alert('Fallo Interno en BD: ' + err.error.message);
            } else {
              alert('Atención: Fallo en la conexión, revisa tu servidor.');
            }
          });
        }
      });
    }
  }
}
