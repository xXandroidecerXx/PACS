import { Component, ChangeDetectorRef, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpParams } from '@angular/common/http';


export interface PacienteCita {
  historia: number;
  ci: string;
  nombre: string;
  apellido: string;
  fecha_nac: string | null;
  sexo: string;
}

interface PacientesResponse {
  success: boolean;
  pacientes: PacienteCita[];
}

@Component({
  selector: 'app-citas',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './citas.html',
  styleUrl: './citas.scss',
})
export class Citas implements OnInit {
  historialBusqueda = '';
  pacienteEncontrado: PacienteCita | null = null;
  pacientesCoincidentes: PacienteCita[] = [];
  isSearching = false;
  isSaving = false;

  tipo_estudio = 'Radiografía Abdominal';
  diagnostico_princi = '';

  medico_id: number | null = null;
  notification: { type: 'success' | 'error', message: string } | null = null;

  constructor(private http: HttpClient, private cdr: ChangeDetectorRef) { }

  ngOnInit() {
    const usuarioStr = localStorage.getItem('usuario');
    if (usuarioStr) {
      const user = JSON.parse(usuarioStr);
      this.medico_id = user.medico_id;
    }
  }

  fechaSolicitud = new Date().toLocaleDateString('es-ES', { year: 'numeric', month: 'long', day: 'numeric' });
  edadPaciente = '';
  fechaNacimientoStr = '';

  buscarPaciente() {
    const termino = this.historialBusqueda.trim();
    if (!termino) return;

    this.isSearching = true;
    this.pacienteEncontrado = null;
    this.pacientesCoincidentes = [];
    this.notification = null;

    const params = new HttpParams().set('q', termino);
    this.http.get<PacientesResponse>('https://api.varnetta.com/api/pacientes', { params }).subscribe({
      next: (res) => {
        this.isSearching = false;
        const pacientes = res.success && Array.isArray(res.pacientes) ? res.pacientes : [];

        if (pacientes.length === 1) {
          this.seleccionarPaciente(pacientes[0]);
        } else if (pacientes.length > 1) {
          this.pacientesCoincidentes = pacientes;
        } else {
          this.mostrarPacienteNoEncontrado();
        }
        this.cdr.detectChanges();
      },
      error: () => {
        this.isSearching = false;
        this.mostrarPacienteNoEncontrado();
      }
    });
  }

  seleccionarPaciente(paciente: PacienteCita) {
    this.pacienteEncontrado = paciente;
    this.pacientesCoincidentes = [];
    this.notification = null;
    this.calcularDatosExtra(paciente.fecha_nac);
  }

  private mostrarPacienteNoEncontrado() {
    this.notification = { type: 'error', message: 'Paciente no encontrado o no registrado.' };
    this.cdr.detectChanges();
    setTimeout(() => { this.notification = null; this.cdr.detectChanges(); }, 4000);
  }

  calcularDatosExtra(fechaNacStr: string | null) {
    if (!fechaNacStr) {
      this.edadPaciente = 'Desconocida';
      this.fechaNacimientoStr = 'Desconocida';
      return;
    }
    const fechaNac = new Date(fechaNacStr);

    const parts = fechaNacStr.split('-');
    if (parts.length === 3) {
      this.fechaNacimientoStr = `${parts[2]}/${parts[1]}/${parts[0]}`;
    } else {
      this.fechaNacimientoStr = fechaNacStr;
    }

    const hoy = new Date();
    let edad = hoy.getFullYear() - fechaNac.getFullYear();
    const m = hoy.getMonth() - fechaNac.getMonth();
    if (m < 0 || (m === 0 && hoy.getDate() < fechaNac.getDate())) {
      edad--;
    }
    this.edadPaciente = edad.toString() + ' años';
  }

  programarCita() {
    if (!this.pacienteEncontrado || !this.medico_id) {
      this.notification = { type: 'error', message: 'Faltan datos del paciente o sesión inválida.' };
      return;
    }

    this.isSaving = true;
    this.notification = null;

    const payload = {
      paciente_id: this.pacienteEncontrado.historia,
      medico_id: this.medico_id,
      tipo_estudio: this.tipo_estudio,
      diagnostico_princi: this.diagnostico_princi
    };

    this.http.post<any>('https://api.varnetta.com/api/ordenes', payload).subscribe({
      next: (res) => {
        this.isSaving = false;
        this.notification = { type: 'success', message: res.message };

        if (res.orden_id) {
          window.open(`https://api.varnetta.com/api/ordenes/${res.orden_id}/documento`, '_blank');
        }

        this.pacienteEncontrado = null;
        this.pacientesCoincidentes = [];
        this.historialBusqueda = '';
        this.diagnostico_princi = '';
        this.tipo_estudio = 'Radiografía Abdominal';

        this.cdr.detectChanges();
        setTimeout(() => { this.notification = null; this.cdr.detectChanges(); }, 4000);
      },
      error: (err) => {
        this.isSaving = false;
        this.notification = { type: 'error', message: err.error?.message || 'Error al programar la cita.' };
        this.cdr.detectChanges();
        setTimeout(() => { this.notification = null; this.cdr.detectChanges(); }, 4000);
      }
    });
  }
}
