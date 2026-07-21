import {
  ChangeDetectorRef,
  Component,
  HostListener,
  OnDestroy,
  OnInit
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';

type EstadoInforme = 'Pendiente' | 'Terminado' | 'Observado';
type NotificationType = 'success' | 'error' | 'info';
type UnknownRecord = Record<string, unknown>;

export interface InformeAdminItem {
  informe_id: number;
  estudio_id?: number;
  orden_id?: number;
  estado_revision?: string;
  estado_ui?: string;
  conclusion?: string;
  hallazgos?: unknown[] | null;
  observaciones_medico?: string | null;
  fecha_emision?: string | null;
  fecha_revision?: string | null;
  actualizado_en?: string | null;
  version?: number;
  especialista?: string | null;
  medico?: string | null;
  medico_revisor?: string | null;
  paciente?: string;
  historia?: string | number;
  ci?: string | number;
  tipo_estudio?: string;
  diagnostico?: string;
  fecha_estudio?: string | null;
  estudio?: UnknownRecord;
  [key: string]: unknown;
}

interface HallazgoEditable extends UnknownRecord {
  nota: string;
}

@Component({
  selector: 'app-informes-admin',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './informes-admin.html',
  styleUrl: './informes-admin.scss'
})
export class InformesAdmin implements OnInit, OnDestroy {
  private readonly apiUrl = ['localhost', '127.0.0.1'].includes(window.location.hostname)
    ? 'http://127.0.0.1:5000/api'
    : 'https://api.varnetta.com/api';
  private readonly refreshEveryMs = 10_000;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private notificationTimer: ReturnType<typeof setTimeout> | null = null;
  private requestInFlight = false;

  usuarioId: number | null = null;
  informes: InformeAdminItem[] = [];
  informeSeleccionado: InformeAdminItem | null = null;
  informeEnEdicion: InformeAdminItem | null = null;
  informeAEliminar: InformeAdminItem | null = null;

  filtroEstado: 'Todos' | EstadoInforme = 'Todos';
  filtroTexto = '';
  conclusionDraft = '';
  hallazgosDraft: HallazgoEditable[] = [];
  deleteConfirmationText = '';

  isLoading = true;
  isRefreshing = false;
  isSaving = false;
  isDeleting = false;
  downloadingInformeId: number | null = null;
  loadError = '';
  syncDisconnected = false;
  ultimaActualizacion: Date | null = null;
  notification: { type: NotificationType; message: string } | null = null;

  constructor(private http: HttpClient, private cdr: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.usuarioId = this.getUsuarioId();
    if (!this.usuarioId) {
      this.isLoading = false;
      this.loadError = 'No se pudo identificar al administrador. Vuelve a iniciar sesión.';
      return;
    }

    this.cargarInformes();
    this.refreshTimer = setInterval(() => this.cargarInformes(true), this.refreshEveryMs);
  }

  ngOnDestroy(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    if (this.notificationTimer) clearTimeout(this.notificationTimer);
  }

  get informesFiltrados(): InformeAdminItem[] {
    const texto = this.normalizarTexto(this.filtroTexto);
    return this.informes.filter((informe) => {
      if (this.filtroEstado !== 'Todos' && this.getEstado(informe) !== this.filtroEstado) {
        return false;
      }
      if (!texto) return true;

      return [
        informe.informe_id,
        informe.estudio_id,
        informe.orden_id,
        this.getPaciente(informe),
        this.getHistoria(informe),
        this.getTipoEstudio(informe),
        informe.especialista,
        informe.medico,
        informe.conclusion
      ]
        .map((value) => this.normalizarTexto(value))
        .join(' ')
        .includes(texto);
    });
  }

  get totalPendientes(): number {
    return this.contarPorEstado('Pendiente');
  }

  get totalTerminados(): number {
    return this.contarPorEstado('Terminado');
  }

  get totalObservados(): number {
    return this.contarPorEstado('Observado');
  }

  get edicionInvalida(): boolean {
    return this.conclusionDraft.trim().length === 0 || this.conclusionDraft.length > 10_000;
  }

  get puedeConfirmarEliminacion(): boolean {
    return this.deleteConfirmationText.trim().toUpperCase() === 'ELIMINAR';
  }

  cargarInformes(silencioso = false): void {
    if (!this.usuarioId || this.requestInFlight) return;
    this.requestInFlight = true;
    this.isRefreshing = silencioso;
    if (!silencioso) {
      this.isLoading = true;
      this.loadError = '';
    }

    this.http
      .get<{ success?: boolean; informes?: InformeAdminItem[] }>(
        `${this.apiUrl}/admin/informes?usuario_id=${this.usuarioId}`
      )
      .subscribe({
        next: (response) => {
          this.informes = Array.isArray(response?.informes) ? response.informes : [];
          this.ultimaActualizacion = new Date();
          this.syncDisconnected = false;
          this.reconciliarSeleccion();
          this.finalizarCarga();
        },
        error: (error) => {
          if (silencioso && this.informes.length > 0) {
            this.syncDisconnected = true;
          } else {
            this.loadError =
              error?.error?.message || 'No se pudieron cargar los informes del sistema.';
          }
          this.finalizarCarga();
        }
      });
  }

  abrirDetalle(informe: InformeAdminItem): void {
    this.informeSeleccionado = informe;
  }

  cerrarDetalle(): void {
    if (this.isSaving || this.isDeleting) return;
    this.informeSeleccionado = null;
  }

  abrirEdicion(informe: InformeAdminItem): void {
    this.informeEnEdicion = informe;
    this.conclusionDraft = String(informe.conclusion || '');
    this.hallazgosDraft = this.prepararHallazgos(informe.hallazgos);
  }

  cerrarEdicion(): void {
    if (this.isSaving) return;
    this.informeEnEdicion = null;
    this.conclusionDraft = '';
    this.hallazgosDraft = [];
  }

  guardarEdicion(): void {
    const informe = this.informeEnEdicion;
    if (!informe || !this.usuarioId || this.edicionInvalida || this.isSaving) return;

    this.isSaving = true;
    const payload = {
      usuario_id: this.usuarioId,
      conclusion: this.conclusionDraft.trim(),
      hallazgos: this.hallazgosDraft.map((hallazgo) => ({ ...hallazgo }))
    };

    this.http
      .put<{ message?: string; informe?: InformeAdminItem }>(
        `${this.apiUrl}/admin/informes/${informe.informe_id}`,
        payload
      )
      .subscribe({
        next: (response) => {
          if (response?.informe) this.reemplazarInforme(response.informe);
          this.isSaving = false;
          this.cerrarEdicion();
          this.mostrarNotificacion(
            'success',
            response?.message ||
              'Informe actualizado. Quedó pendiente de que el médico termine la nueva versión.'
          );
          this.cargarInformes(true);
        },
        error: (error) => {
          this.isSaving = false;
          this.mostrarNotificacion(
            'error',
            error?.error?.message || 'No se pudo actualizar el informe.'
          );
        }
      });
  }

  abrirEliminacion(informe: InformeAdminItem): void {
    this.informeAEliminar = informe;
    this.deleteConfirmationText = '';
  }

  cerrarEliminacion(): void {
    if (this.isDeleting) return;
    this.informeAEliminar = null;
    this.deleteConfirmationText = '';
  }

  eliminarInforme(): void {
    const informe = this.informeAEliminar;
    if (!informe || !this.usuarioId || !this.puedeConfirmarEliminacion || this.isDeleting) {
      return;
    }

    this.isDeleting = true;
    this.http
      .delete<{ message?: string }>(
        `${this.apiUrl}/admin/informes/${informe.informe_id}?usuario_id=${this.usuarioId}`
      )
      .subscribe({
        next: (response) => {
          this.informes = this.informes.filter(
            (item) => item.informe_id !== informe.informe_id
          );
          if (this.informeSeleccionado?.informe_id === informe.informe_id) {
            this.informeSeleccionado = null;
          }
          this.isDeleting = false;
          this.cerrarEliminacion();
          this.mostrarNotificacion(
            'success',
            response?.message || 'Informe eliminado correctamente.'
          );
          this.cargarInformes(true);
        },
        error: (error) => {
          this.isDeleting = false;
          this.mostrarNotificacion(
            'error',
            error?.error?.message || 'No se pudo eliminar el informe.'
          );
        }
      });
  }

  descargarWord(informe: InformeAdminItem): void {
    if (!this.usuarioId || this.downloadingInformeId !== null) return;
    this.downloadingInformeId = informe.informe_id;

    this.http
      .get(
        `${this.apiUrl}/informes/${informe.informe_id}/word?usuario_id=${this.usuarioId}`,
        { responseType: 'blob' }
      )
      .subscribe({
        next: (file) => {
          const objectUrl = URL.createObjectURL(file);
          const anchor = document.createElement('a');
          anchor.href = objectUrl;
          anchor.download = `informe-${informe.informe_id}.docx`;
          anchor.style.display = 'none';
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
          URL.revokeObjectURL(objectUrl);
          this.downloadingInformeId = null;
          this.mostrarNotificacion('success', 'Documento Word descargado correctamente.');
        },
        error: (error) => {
          this.downloadingInformeId = null;
          this.mostrarNotificacion(
            'error',
            error?.error?.message || 'No se pudo generar el documento Word.'
          );
        }
      });
  }

  getEstado(informe: InformeAdminItem): EstadoInforme {
    const estado = this.normalizarTexto(informe.estado_revision || informe.estado_ui);
    if (
      estado.includes('termin') ||
      estado.includes('aprob') ||
      estado.includes('final')
    ) {
      return 'Terminado';
    }
    if (estado.includes('observ') || estado.includes('devuelt')) return 'Observado';
    return 'Pendiente';
  }

  getEstadoClass(informe: InformeAdminItem): string {
    return this.getEstado(informe).toLowerCase();
  }

  getPaciente(informe: InformeAdminItem): string {
    return this.valorTexto(informe.paciente) || this.valorEstudio(informe, 'paciente') || 'Sin nombre';
  }

  getHistoria(informe: InformeAdminItem): string {
    return this.valorTexto(informe.historia) || this.valorEstudio(informe, 'historia') || '—';
  }

  getCi(informe: InformeAdminItem): string {
    return this.valorTexto(informe.ci) || this.valorEstudio(informe, 'ci') || '—';
  }

  getTipoEstudio(informe: InformeAdminItem): string {
    return this.valorTexto(informe.tipo_estudio) || this.valorEstudio(informe, 'tipo_estudio') || 'Estudio de imagenología';
  }

  getDiagnostico(informe: InformeAdminItem): string {
    return this.valorTexto(informe.diagnostico) || this.valorEstudio(informe, 'diagnostico') || 'No especificado';
  }

  getFechaEstudio(informe: InformeAdminItem): string | null {
    return this.valorTexto(informe.fecha_estudio) || this.valorEstudio(informe, 'fecha_estudio') || informe.fecha_emision || null;
  }

  getHallazgos(informe: InformeAdminItem): unknown[] {
    return Array.isArray(informe.hallazgos) ? informe.hallazgos : [];
  }

  getHallazgoTexto(hallazgo: unknown): string {
    if (typeof hallazgo === 'string') return hallazgo;
    if (!hallazgo || typeof hallazgo !== 'object') return 'Hallazgo clínico registrado';
    const item = hallazgo as UnknownRecord;
    return this.valorTexto(item['nota']) || this.valorTexto(item['texto']) || this.valorTexto(item['tipo']) || 'Medición del visor DICOM';
  }

  getHallazgoReferencia(hallazgo: HallazgoEditable): string {
    return this.valorTexto(hallazgo['texto']) || this.valorTexto(hallazgo['tipo']) || 'Hallazgo del visor DICOM';
  }

  trackByInformeId(_index: number, informe: InformeAdminItem): number {
    return informe.informe_id;
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.informeAEliminar) {
      this.cerrarEliminacion();
    } else if (this.informeEnEdicion) {
      this.cerrarEdicion();
    } else if (this.informeSeleccionado) {
      this.cerrarDetalle();
    }
  }

  private contarPorEstado(estado: EstadoInforme): number {
    return this.informes.filter((informe) => this.getEstado(informe) === estado).length;
  }

  private prepararHallazgos(value: unknown[] | null | undefined): HallazgoEditable[] {
    if (!Array.isArray(value)) return [];
    return value.map((item) => {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const source = item as UnknownRecord;
        return { ...source, nota: this.valorTexto(source['nota']) };
      }
      const texto = this.valorTexto(item);
      return { texto, nota: texto };
    });
  }

  private getUsuarioId(): number | null {
    const raw = localStorage.getItem('usuario');
    if (!raw) return null;
    try {
      const usuario = JSON.parse(raw) as UnknownRecord;
      const id = Number(usuario['usuario_id'] ?? usuario['id']);
      return Number.isInteger(id) && id > 0 ? id : null;
    } catch {
      return null;
    }
  }

  private finalizarCarga(): void {
    this.requestInFlight = false;
    this.isLoading = false;
    this.isRefreshing = false;
    this.cdr.detectChanges();
  }

  private reconciliarSeleccion(): void {
    if (!this.informeSeleccionado) return;
    this.informeSeleccionado =
      this.informes.find(
        (informe) => informe.informe_id === this.informeSeleccionado?.informe_id
      ) ?? null;
  }

  private reemplazarInforme(informe: InformeAdminItem): void {
    const index = this.informes.findIndex((item) => item.informe_id === informe.informe_id);
    if (index < 0) return;
    this.informes = [
      ...this.informes.slice(0, index),
      { ...this.informes[index], ...informe },
      ...this.informes.slice(index + 1)
    ];
    this.reconciliarSeleccion();
  }

  private mostrarNotificacion(type: NotificationType, message: string): void {
    if (this.notificationTimer) clearTimeout(this.notificationTimer);
    this.notification = { type, message };
    this.notificationTimer = setTimeout(() => {
      this.notification = null;
      this.cdr.detectChanges();
    }, 4_500);
    this.cdr.detectChanges();
  }

  private valorEstudio(informe: InformeAdminItem, key: string): string {
    const estudio = informe.estudio;
    return estudio && typeof estudio === 'object' ? this.valorTexto(estudio[key]) : '';
  }

  private valorTexto(value: unknown): string {
    return value === null || value === undefined ? '' : String(value).trim();
  }

  private normalizarTexto(value: unknown): string {
    return this.valorTexto(value)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }
}
