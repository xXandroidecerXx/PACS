import { Component, ChangeDetectorRef, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { forkJoin, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';
import { LettersOnlyDirective, NumbersOnlyDirective } from '../../shared/directives';

type TabKey = 'pacientes' | 'medicos' | 'tecnicos' | 'especialistas';

interface StatCard {
  key: 'pacientes' | 'medicos' | 'especialistas' | 'ordenes' | 'estudios';
  title: string;
  value: number | null;
  subtitle: string;
  tone: 'accent' | 'success' | 'warning';
}

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [CommonModule, FormsModule, LettersOnlyDirective, NumbersOnlyDirective],
  templateUrl: './dashboard.html',
  styleUrl: './dashboard.scss'
})
export class Dashboard implements OnInit {
  private readonly apiUrl = ['localhost', '127.0.0.1'].includes(window.location.hostname)
    ? 'http://127.0.0.1:5000/api'
    : 'https://api.varnetta.com/api';

  private readonly tabOrder: TabKey[] = ['pacientes', 'medicos', 'tecnicos', 'especialistas'];

  activeTab: TabKey = 'pacientes';

  statsLoading = true;

  stats: StatCard[] = [
    { key: 'pacientes', title: 'Pacientes Totales', value: null, subtitle: 'Registrados en el sistema', tone: 'accent' },
    { key: 'medicos', title: 'Médicos Activos', value: null, subtitle: 'Con acceso habilitado', tone: 'success' },
    { key: 'especialistas', title: 'Especialistas', value: null, subtitle: 'Registrados en el sistema', tone: 'accent' },
    { key: 'ordenes', title: 'Órdenes Pendientes', value: null, subtitle: 'Esperando estudio técnico', tone: 'warning' },
    { key: 'estudios', title: 'Estudios Pendientes', value: null, subtitle: 'Esperando informe', tone: 'warning' },
  ];

  pacienteForm = {
    historia: '', ci: '', nombre: '', apellido: '', fecha_nac: '', sexo: ''
  };

  medicoForm = {
    username: '', password: '', nombre: '', apellido: '', consultorio: ''
  };

  tecnicoForm = {
    username: '', password: '', nombre: '', apellido: ''
  };

  especialistaForm = {
    username: '', password: '', nombre: '', apellido: '', especialidad: ''
  };

  notification: { type: 'success' | 'error', message: string } | null = null;
  isSaving = false;

  constructor(private http: HttpClient, private cdr: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.cargarEstadisticas();
  }

  switchTab(tab: TabKey) {
    this.activeTab = tab;
    this.notification = null; // Clear notification when switching tabs
  }

  onTabKeydown(event: KeyboardEvent) {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const currentIndex = this.tabOrder.indexOf(this.activeTab);
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const nextIndex = (currentIndex + delta + this.tabOrder.length) % this.tabOrder.length;
    const nextTab = this.tabOrder[nextIndex];
    this.switchTab(nextTab);

    const target = event.currentTarget as HTMLElement;
    queueMicrotask(() => {
      target.querySelector<HTMLElement>(`#tab-${nextTab}`)?.focus();
    });
  }

  private getUsuarioId(): number | null {
    const raw = localStorage.getItem('usuario');
    if (!raw) return null;
    try {
      const usuario = JSON.parse(raw) as Record<string, unknown>;
      const id = Number(usuario['usuario_id'] ?? usuario['id']);
      return Number.isInteger(id) && id > 0 ? id : null;
    } catch {
      return null;
    }
  }

  private cargarEstadisticas(): void {
    const usuarioId = this.getUsuarioId();

    const pacientes$ = this.http.get<any>(`${this.apiUrl}/pacientes`).pipe(
      map((r) => (r?.pacientes ?? []).length as number),
      catchError(() => of(null))
    );
    const medicos$ = this.http.get<any>(`${this.apiUrl}/medicos`).pipe(
      map((r) => (r?.medicos ?? []).filter((m: any) => m.estado === true).length as number),
      catchError(() => of(null))
    );
    const especialistas$ = this.http.get<any>(`${this.apiUrl}/especialistas`).pipe(
      map((r) => (r?.especialistas ?? []).length as number),
      catchError(() => of(null))
    );
    const ordenes$ = this.http.get<any>(`${this.apiUrl}/ordenes`).pipe(
      map((r) => (r?.ordenes ?? []).length as number),
      catchError(() => of(null))
    );
    const estudios$ = usuarioId
      ? this.http
          .get<any>(`${this.apiUrl}/estudios/pendientes-informe?usuario_id=${usuarioId}&estado=pendiente`)
          .pipe(
            map((r) => (typeof r?.cantidad === 'number' ? r.cantidad : null)),
            catchError(() => of(null))
          )
      : of(null);

    forkJoin([pacientes$, medicos$, especialistas$, ordenes$, estudios$]).subscribe(
      ([pacientes, medicos, especialistas, ordenes, estudios]) => {
        this.statsLoading = false;
        this.stats[0].value = pacientes;
        this.stats[1].value = medicos;
        this.stats[2].value = especialistas;
        this.stats[3].value = ordenes;
        this.stats[4].value = estudios;
        this.cdr.detectChanges();
      }
    );
  }

  savePaciente() {
    this.isSaving = true;
    this.notification = null;
    this.http.post<any>(`${this.apiUrl}/pacientes`, this.pacienteForm).subscribe({
      next: (response) => {
        this.isSaving = false;
        this.notification = { type: 'success', message: response.message };
        this.pacienteForm = { historia: '', ci: '', nombre: '', apellido: '', fecha_nac: '', sexo: '' };
        this.cargarEstadisticas();
        this.cdr.detectChanges();
        setTimeout(() => {
          this.notification = null;
          this.cdr.detectChanges();
        }, 4000);
      },
      error: (err) => {
        this.isSaving = false;
        const msg = err.error?.message || 'Error de conexión con el servidor.';
        this.notification = { type: 'error', message: msg };
        this.cdr.detectChanges();
        setTimeout(() => {
          this.notification = null;
          this.cdr.detectChanges();
        }, 4000);
      }
    });
  }

  saveMedico() {
    this.isSaving = true;
    this.notification = null;
    this.http.post<any>(`${this.apiUrl}/medicos`, this.medicoForm).subscribe({
      next: (response) => {
        this.isSaving = false;
        this.notification = { type: 'success', message: response.message };
        this.medicoForm = { username: '', password: '', nombre: '', apellido: '', consultorio: '' };
        this.cargarEstadisticas();
        this.cdr.detectChanges();
        setTimeout(() => {
          this.notification = null;
          this.cdr.detectChanges();
        }, 4000);
      },
      error: (err) => {
        this.isSaving = false;
        const msg = err.error?.message || 'Error de conexión con el servidor.';
        this.notification = { type: 'error', message: msg };
        this.cdr.detectChanges();
        setTimeout(() => {
          this.notification = null;
          this.cdr.detectChanges();
        }, 4000);
      }
    });
  }

  saveTecnico() {
    this.isSaving = true;
    this.notification = null;
    this.http.post<any>(`${this.apiUrl}/tecnicos`, this.tecnicoForm).subscribe({
      next: (response) => {
        this.isSaving = false;
        this.notification = { type: 'success', message: response.message };
        this.tecnicoForm = { username: '', password: '', nombre: '', apellido: '' };
        this.cargarEstadisticas();
        this.cdr.detectChanges();
        setTimeout(() => {
          this.notification = null;
          this.cdr.detectChanges();
        }, 4000);
      },
      error: (err) => {
        this.isSaving = false;
        const msg = err.error?.message || 'Error de conexión con el servidor.';
        this.notification = { type: 'error', message: msg };
        this.cdr.detectChanges();
        setTimeout(() => {
          this.notification = null;
          this.cdr.detectChanges();
        }, 4000);
      }
    });
  }

  saveEspecialista() {
    this.isSaving = true;
    this.notification = null;
    this.http.post<any>(`${this.apiUrl}/especialistas`, this.especialistaForm).subscribe({
      next: (response) => {
        this.isSaving = false;
        this.notification = { type: 'success', message: response.message };
        this.especialistaForm = { username: '', password: '', nombre: '', apellido: '', especialidad: '' };
        this.cargarEstadisticas();
        this.cdr.detectChanges();
        setTimeout(() => {
          this.notification = null;
          this.cdr.detectChanges();
        }, 4000);
      },
      error: (err) => {
        this.isSaving = false;
        const msg = err.error?.message || 'Error de conexión con el servidor.';
        this.notification = { type: 'error', message: msg };
        this.cdr.detectChanges();
        setTimeout(() => {
          this.notification = null;
          this.cdr.detectChanges();
        }, 4000);
      }
    });
  }
}
