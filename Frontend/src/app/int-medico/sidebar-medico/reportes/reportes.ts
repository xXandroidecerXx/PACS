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
import {
  HallazgoDicom,
  Visor,
  VisorDicomEstudio,
  VisorDicomRadiografia
} from '../../../visor/visor';

type EstadoRevision = 'Pendiente' | 'Terminado' | 'Observado';
type DecisionRevision = 'terminar' | 'observar';
type NotificationType = 'success' | 'error' | 'info';
type UnknownRecord = Record<string, unknown>;

export interface InformeMedicoItem {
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
  version?: number;
  especialista?: string | null;
  paciente?: string;
  historia?: string | number;
  ci?: string | number;
  medico?: string;
  tipo_estudio?: string;
  diagnostico?: string;
  fecha_estudio?: string | null;
  estudio?: UnknownRecord;
  [key: string]: unknown;
}

interface RevisionDialogState {
  decision: DecisionRevision;
  informe: InformeMedicoItem;
}

@Component({
  selector: 'app-reportes',
  standalone: true,
  imports: [CommonModule, FormsModule, Visor],
  templateUrl: './reportes.html',
  styleUrl: './reportes.scss'
})
export class Reportes implements OnInit, OnDestroy {
  private readonly apiUrl = ['localhost', '127.0.0.1'].includes(window.location.hostname)
    ? 'http://127.0.0.1:5000/api'
    : 'https://api.varnetta.com/api';
  private readonly refreshEveryMs = 10_000;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private notificationTimer: ReturnType<typeof setTimeout> | null = null;
  private requestInFlight = false;

  usuarioId: number | null = null;
  informes: InformeMedicoItem[] = [];
  informeSeleccionado: InformeMedicoItem | null = null;
  revisionDialog: RevisionDialogState | null = null;
  observacionesDraft = '';
  conclusionDraft = '';
  hallazgosDraft: HallazgoDicom[] = [];
  visorInforme: InformeMedicoItem | null = null;
  visorEstudio: VisorDicomEstudio | null = null;

  filtroEstado: 'Todos' | EstadoRevision = 'Todos';
  filtroTexto = '';
  isLoading = true;
  isRefreshing = false;
  isSavingRevision = false;
  isSavingDraft = false;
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
      this.loadError = 'No se pudo identificar al médico. Vuelve a iniciar sesión.';
      return;
    }

    this.cargarInformes();
    this.refreshTimer = setInterval(() => this.cargarInformes(true), this.refreshEveryMs);
  }

  ngOnDestroy(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    if (this.notificationTimer) clearTimeout(this.notificationTimer);
  }

  get informesFiltrados(): InformeMedicoItem[] {
    const texto = this.normalizarTexto(this.filtroTexto);
    return this.informes.filter((informe) => {
      if (
        this.filtroEstado !== 'Todos' &&
        this.getEstado(informe) !== this.filtroEstado
      ) {
        return false;
      }
      if (!texto) return true;

      return [
        this.getPaciente(informe),
        this.getHistoria(informe),
        this.getCi(informe),
        this.getTipoEstudio(informe),
        informe.especialista,
        informe.informe_id,
        informe.estudio_id,
        informe.orden_id
      ]
        .map((value) => this.normalizarTexto(value))
        .join(' ')
        .includes(texto);
    });
  }

  get totalPendientes(): number {
    return this.informes.filter((informe) => this.getEstado(informe) === 'Pendiente').length;
  }

  get totalTerminados(): number {
    return this.informes.filter((informe) => this.getEstado(informe) === 'Terminado').length;
  }

  get totalObservados(): number {
    return this.informes.filter((informe) => this.getEstado(informe) === 'Observado').length;
  }

  get comentarioRevisionInvalido(): boolean {
    return (
      this.revisionDialog?.decision === 'observar' &&
      this.observacionesDraft.trim().length === 0
    );
  }

  cargarInformes(silencioso = false): void {
    if (!this.usuarioId || this.requestInFlight) return;

    this.requestInFlight = true;
    if (silencioso) {
      this.isRefreshing = true;
    } else {
      this.isLoading = true;
      this.loadError = '';
    }

    this.http
      .get<{ success?: boolean; informes?: InformeMedicoItem[] }>(
        `${this.apiUrl}/informes/medico/${this.usuarioId}`
      )
      .subscribe({
        next: (response) => {
          this.informes = Array.isArray(response?.informes) ? response.informes : [];
          this.ultimaActualizacion = new Date();
          this.syncDisconnected = false;
          this.reconciliarInformeSeleccionado();
          this.finalizarCarga();
        },
        error: (error) => {
          this.finalizarCarga();
          if (silencioso && this.informes.length > 0) {
            this.syncDisconnected = true;
          } else {
            this.loadError =
              error?.error?.message || 'No se pudieron cargar los informes para revisión.';
          }
        }
      });
  }

  abrirDetalle(informe: InformeMedicoItem): void {
    this.informeSeleccionado = informe;
    this.conclusionDraft = this.valorTexto(informe.conclusion);
    this.hallazgosDraft = this.clonarHallazgos(informe.hallazgos);
  }

  cerrarDetalle(): void {
    if (this.isSavingRevision || this.isSavingDraft) return;
    this.informeSeleccionado = null;
    this.conclusionDraft = '';
    this.hallazgosDraft = [];
  }

  abrirVisor(informe: InformeMedicoItem): void {
    if (this.getRadiografias(informe).length === 0) {
      this.mostrarNotificacion('info', 'Este estudio no tiene imágenes DICOM disponibles.');
      return;
    }
    if (this.informeSeleccionado?.informe_id !== informe.informe_id) {
      this.informeSeleccionado = informe;
      this.conclusionDraft = this.valorTexto(informe.conclusion);
      this.hallazgosDraft = this.clonarHallazgos(informe.hallazgos);
    }
    this.visorInforme = informe;
    this.visorEstudio = this.crearEstudioVisor(informe);
  }

  cerrarVisor(): void {
    this.visorInforme = null;
    this.visorEstudio = null;
  }

  actualizarHallazgosDesdeVisor(hallazgos: HallazgoDicom[]): void {
    this.hallazgosDraft = this.clonarHallazgos(hallazgos);
    if (this.informeSeleccionado) {
      this.informeSeleccionado = {
        ...this.informeSeleccionado,
        hallazgos: this.clonarHallazgos(hallazgos)
      };
    }
  }

  get visorEditable(): boolean {
    if (!this.visorInforme) return false;
    const informeActualizado =
      this.informes.find((item) => item.informe_id === this.visorInforme?.informe_id) ??
      this.visorInforme;
    return this.getEstado(informeActualizado) === 'Pendiente';
  }

  abrirRevision(decision: DecisionRevision, informe: InformeMedicoItem): void {
    if (this.getEstado(informe) !== 'Pendiente') return;
    if (this.informeSeleccionado?.informe_id !== informe.informe_id) {
      this.informeSeleccionado = informe;
      this.conclusionDraft = this.valorTexto(informe.conclusion);
      this.hallazgosDraft = this.clonarHallazgos(informe.hallazgos);
    }
    this.revisionDialog = { decision, informe };
    this.observacionesDraft = '';
  }

  cerrarRevision(): void {
    if (this.isSavingRevision) return;
    this.revisionDialog = null;
    this.observacionesDraft = '';
  }

  enviarRevision(): void {
    const dialog = this.revisionDialog;
    if (!dialog || !this.usuarioId || this.isSavingRevision) return;
    if (dialog.decision === 'observar' && this.comentarioRevisionInvalido) return;

    this.isSavingRevision = true;
    const payload = {
      usuario_id: this.usuarioId,
      decision: dialog.decision,
      observaciones: this.observacionesDraft.trim(),
      conclusion: this.conclusionDraft.trim(),
      hallazgos: this.getHallazgosDraftPara(dialog.informe)
    };

    this.http
      .patch<{ message?: string; informe?: InformeMedicoItem }>(
        `${this.apiUrl}/informes/${dialog.informe.informe_id}/revision`,
        payload
      )
      .subscribe({
        next: (response) => {
          if (response?.informe) this.reemplazarInforme(response.informe);
          const terminado = dialog.decision === 'terminar';
          this.isSavingRevision = false;
          this.revisionDialog = null;
          this.observacionesDraft = '';
          this.mostrarNotificacion(
            'success',
            response?.message ||
              (terminado
                ? 'Informe marcado como terminado.'
                : 'Informe devuelto a la especialista con observaciones.')
          );
          this.cargarInformes(true);
        },
        error: (error) => {
          this.isSavingRevision = false;
          this.mostrarNotificacion(
            'error',
            error?.error?.message || 'No se pudo registrar la revisión del informe.'
          );
        }
      });
  }

  guardarEdicionMedica(): void {
    const informe = this.informeSeleccionado;
    const conclusion = this.conclusionDraft.trim();
    if (
      !informe ||
      !this.usuarioId ||
      this.isSavingDraft ||
      this.getEstado(informe) !== 'Pendiente'
    ) {
      return;
    }
    if (!conclusion) {
      this.mostrarNotificacion('error', 'La conclusión no puede quedar vacía.');
      return;
    }

    this.isSavingDraft = true;
    this.http
      .patch<{ message?: string; informe?: InformeMedicoItem }>(
        `${this.apiUrl}/informes/${informe.informe_id}/edicion-medica`,
        {
          usuario_id: this.usuarioId,
          conclusion,
          hallazgos: this.getHallazgosDraftPara(informe)
        }
      )
      .subscribe({
        next: (response) => {
          this.isSavingDraft = false;
          if (response?.informe) this.reemplazarInforme(response.informe);
          if (this.informeSeleccionado) {
            this.informeSeleccionado = {
              ...this.informeSeleccionado,
              conclusion,
              hallazgos: this.clonarHallazgos(this.hallazgosDraft)
            };
          }
          this.mostrarNotificacion(
            'success',
            response?.message || 'Cambios médicos guardados. El informe continúa pendiente.'
          );
        },
        error: (error) => {
          this.isSavingDraft = false;
          this.mostrarNotificacion(
            'error',
            error?.error?.message || 'No se pudieron guardar los cambios del informe.'
          );
        }
      });
  }

  descargarWord(informe: InformeMedicoItem): void {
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
          this.mostrarNotificacion('success', 'El informe Word se descargó correctamente.');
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

  getEstado(informe: InformeMedicoItem): EstadoRevision {
    const estado = this.normalizarTexto(informe.estado_revision || informe.estado_ui);
    if (
      estado.includes('termin') ||
      estado.includes('aprob') ||
      estado.includes('final') ||
      estado.includes('informad')
    ) {
      return 'Terminado';
    }
    if (estado.includes('observ') || estado.includes('devuelt')) return 'Observado';
    return 'Pendiente';
  }

  getEstadoClass(informe: InformeMedicoItem): string {
    return this.getEstado(informe).toLowerCase();
  }

  getPaciente(informe: InformeMedicoItem): string {
    return this.valorTexto(informe.paciente) || this.valorEstudio(informe, 'paciente') || 'Sin nombre';
  }

  getHistoria(informe: InformeMedicoItem): string {
    return (
      this.valorTexto(informe.historia) ||
      this.valorEstudio(informe, 'historia') ||
      this.valorEstudio(informe, 'historia_clinica') ||
      '—'
    );
  }

  getCi(informe: InformeMedicoItem): string {
    return this.valorTexto(informe.ci) || this.valorEstudio(informe, 'ci') || '—';
  }

  getTipoEstudio(informe: InformeMedicoItem): string {
    return (
      this.valorTexto(informe.tipo_estudio) ||
      this.valorEstudio(informe, 'tipo_estudio') ||
      'Estudio de imagenología'
    );
  }

  getDiagnostico(informe: InformeMedicoItem): string {
    return (
      this.valorTexto(informe.diagnostico) ||
      this.valorEstudio(informe, 'diagnostico') ||
      this.valorEstudio(informe, 'diagnostico_princi') ||
      'No especificado'
    );
  }

  getFechaEstudio(informe: InformeMedicoItem): string | null {
    return (
      this.valorTexto(informe.fecha_estudio) ||
      this.valorEstudio(informe, 'fecha_estudio') ||
      this.valorEstudio(informe, 'fecha') ||
      informe.fecha_emision ||
      null
    );
  }

  getHallazgos(informe: InformeMedicoItem): unknown[] {
    return Array.isArray(informe.hallazgos) ? informe.hallazgos : [];
  }

  getRadiografias(informe: InformeMedicoItem): VisorDicomRadiografia[] {
    const estudio = informe.estudio;
    if (!estudio || typeof estudio !== 'object') return [];
    const radiografias = estudio['radiografias'];
    return Array.isArray(radiografias)
      ? radiografias.filter(
          (item): item is VisorDicomRadiografia => typeof item === 'object' && item !== null
        )
      : [];
  }

  getHallazgoTexto(hallazgo: unknown): string {
    if (typeof hallazgo === 'string') return hallazgo;
    if (!hallazgo || typeof hallazgo !== 'object') return 'Hallazgo registrado en el visor DICOM';
    const item = hallazgo as UnknownRecord;
    return (
      this.valorTexto(item['nota']) ||
      this.valorTexto(item['texto']) ||
      this.valorTexto(item['descripcion']) ||
      this.valorTexto(item['tipo']) ||
      'Medición registrada en el visor DICOM'
    );
  }

  trackByInformeId(_index: number, informe: InformeMedicoItem): number {
    return informe.informe_id;
  }

  @HostListener('document:keydown.escape', ['$event'])
  onEscape(event?: Event): void {
    if (event?.defaultPrevented || this.visorInforme) {
      // El visor compartido gestiona Escape y las manipulaciones activas de Cornerstone.
      return;
    }
    if (this.revisionDialog) {
      this.cerrarRevision();
    } else if (this.informeSeleccionado) {
      this.cerrarDetalle();
    }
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

  private reconciliarInformeSeleccionado(): void {
    if (!this.informeSeleccionado) return;
    const actualizado = this.informes.find(
      (informe) => informe.informe_id === this.informeSeleccionado?.informe_id
    );
    this.informeSeleccionado = actualizado ?? null;
  }

  private reemplazarInforme(informe: InformeMedicoItem): void {
    const index = this.informes.findIndex((item) => item.informe_id === informe.informe_id);
    if (index >= 0) {
      this.informes = [
        ...this.informes.slice(0, index),
        { ...this.informes[index], ...informe },
        ...this.informes.slice(index + 1)
      ];
    }
    this.reconciliarInformeSeleccionado();
  }

  private crearEstudioVisor(informe: InformeMedicoItem): VisorDicomEstudio {
    const estudio =
      informe.estudio && typeof informe.estudio === 'object' ? informe.estudio : {};
    const estudioId = Number(informe.estudio_id ?? estudio['estudio_id']);

    return {
      ...estudio,
      estudio_id: Number.isInteger(estudioId) && estudioId > 0 ? estudioId : 0,
      paciente: this.getPaciente(informe),
      historia: this.getHistoria(informe),
      tipo_estudio: this.getTipoEstudio(informe),
      fecha_estudio: this.getFechaEstudio(informe) ?? undefined,
      radiografias: this.getRadiografias(informe)
    };
  }

  private getHallazgosDraftPara(informe: InformeMedicoItem): HallazgoDicom[] {
    return this.informeSeleccionado?.informe_id === informe.informe_id
      ? this.clonarHallazgos(this.hallazgosDraft)
      : this.clonarHallazgos(informe.hallazgos);
  }

  private clonarHallazgos(value: unknown): HallazgoDicom[] {
    if (!Array.isArray(value)) return [];

    return value
      .filter((item): item is UnknownRecord => typeof item === 'object' && item !== null)
      .map((item) => {
        const coordenadas = Array.isArray(item['coordenadas'])
          ? item['coordenadas'].map((point) => (Array.isArray(point) ? [...point] : []))
          : [];
        const medicion =
          item['medicion'] && typeof item['medicion'] === 'object'
            ? { ...(item['medicion'] as Record<string, number | string>) }
            : {};
        const radiografiaId = Number(item['radiografia_id']);

        return {
          ...item,
          tipo: this.valorTexto(item['tipo']) || 'anotacion',
          texto: this.valorTexto(item['texto']),
          radiografia_id:
            Number.isInteger(radiografiaId) && radiografiaId > 0 ? radiografiaId : null,
          coordenadas,
          medicion
        } as HallazgoDicom;
      });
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

  private valorEstudio(informe: InformeMedicoItem, key: string): string {
    const estudio = informe.estudio;
    if (!estudio || typeof estudio !== 'object') return '';
    return this.valorTexto(estudio[key]);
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
