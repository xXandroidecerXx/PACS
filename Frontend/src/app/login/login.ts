import { Component, ChangeDetectorRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink, Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { CommonModule } from '@angular/common';

@Component({
  selector: 'app-login',
  imports: [FormsModule, RouterLink, CommonModule],
  templateUrl: './login.html',
  styleUrl: './login.scss',
})
export class Login {
  private readonly apiUrl = ['localhost', '127.0.0.1'].includes(window.location.hostname)
    ? 'http://127.0.0.1:5000/api'
    : 'https://api.varnetta.com/api';

  title = 'INSTITUTO DE GASTROENTEROLOGIA BOLIVIANO JAPONES';
  username = '';
  password = '';
  errorMessage = '';
  isLoading = false;

  constructor(
    private http: HttpClient,
    private router: Router,
    private cdr: ChangeDetectorRef
  ) { }

  onSubmit() {
    if (!this.username || !this.password) {
      this.errorMessage = 'Por favor, ingrese su usuario y contraseña.';
      return;
    }

    this.isLoading = true;
    this.errorMessage = '';

    const payload = {
      username: this.username,
      password: this.password
    };

    this.http.post<any>(`${this.apiUrl}/login`, payload).subscribe({
      next: (response) => {
        this.isLoading = false;
        this.cdr.detectChanges();

        localStorage.setItem('usuario', JSON.stringify(response.user));

        const userRol = (response.user.rol || '').toLowerCase();
        if (userRol === 'admin') {
          this.router.navigate(['/int-admin']);
        } else if (userRol === 'medico') {
          this.router.navigate(['/int-medico']);
        } else if (userRol === 'tecnico') {
          this.router.navigate(['/int-tecnico']);
        } else if (userRol === 'especialista') {
          this.router.navigate(['/int-especialista']);
        } else {
          this.router.navigate(['/']);
        }
      },
      error: (err) => {
        this.isLoading = false;

        if (err.status === 401) {
          this.errorMessage = err.error?.message || 'Usuario o contraseña incorrectos.';
        } else if (err.status === 0) {
          this.errorMessage = 'No se pudo conectar con el servidor. Verifica tu conexión e inténtalo de nuevo.';
        } else {
          this.errorMessage = 'Ocurrió un error inesperado al iniciar sesión.';
        }

        this.cdr.detectChanges();
        console.error("Error devuelto:", err);
      }
    });
  }
}
