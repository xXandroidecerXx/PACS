import { ChangeDetectorRef, Component, HostListener, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';

import {
  HallazgoDicom,
  Visor as VisorDicom,
  VisorDicomEstudio,
  VisorDicomRadiografia
} from '../../../visor/visor';

type NotificationType = 'success' | 'error' | 'warning' | 'info';
type UnknownRecord = Record<string, unknown>;

export interface InformeEstudio {
  informe_id?: number;
  conclusion?: string;
  estado_revision?: string;
  observaciones_medico?: string;
  version?: number;
  hallazgos?: HallazgoDicom[];
}

export interface RadiografiaEstudio extends VisorDicomRadiografia {}

export interface EstudioEspecialistaItem extends VisorDicomEstudio {
  orden_id?: number;
  ci?: string | number;
  medico?: string;
  formato?: string;
  estado?: string;
  estado_ui?: string;
  cantidad_dicom?: number;
  cantidad_imagenes?: number;
  radiografias?: RadiografiaEstudio[];
  imagenes?: RadiografiaEstudio[];
  informe?: InformeEstudio;
}

@Component({
  selector: 'app-estudios-especialista',
  standalone: true,
  imports: [CommonModule, FormsModule, VisorDicom],
  templateUrl: './estudios-especialista.html',
  styleUrl: './estudios-especialista.scss'
})
export class EstudiosEspecialista implements OnInit, OnDestroy {
  private readonly apiUrl = ['localhost', '127.0.0.1'].includes(window.location.hostname)
    ? 'http://127.0.0.1:5000/api'
    : 'https://api.varnetta.com/api';
  private readonly autoReportStart = '--- Hallazgos generados desde el visor DICOM ---';
  private readonly autoReportEnd = '--- Fin de hallazgos del visor ---';
  private readonly hallazgosPorEstudio = new Map<number, HallazgoDicom[]>();
  private readonly refreshEveryMs = 10_000;
  private notificationTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;

  estudios: EstudioEspecialistaItem[] = [];
  estudioSeleccionado: EstudioEspecialistaItem | null = null;
  estudioVisor: EstudioEspecialistaItem | null = null;
  hallazgosVisor: HallazgoDicom[] = [];

  filtroTexto = '';
  filtroEstado = 'todos';
  isLoading = true;
  loadError = '';
  conclusionForm = '';
  isSaving = false;
  downloadingInformeId: number | null = null;
  autoReportTruncated = false;
  notification: { type: NotificationType; message: string } | null = null;

  constructor(private readonly http: HttpClient, private readonly cdr: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.cargarEstudiosPendientes();
    this.refreshTimer = setInterval(() => this.cargarEstudiosPendientes(), this.refreshEveryMs);
  }

  ngOnDestroy(): void {
    if (this.notificationTimer) clearTimeout(this.notificationTimer);
    if (this.refreshTimer) clearInterval(this.refreshTimer);
  }

  get estudiosFiltrados(): EstudioEspecialistaItem[] {
    const texto = this.normalizeText(this.filtroTexto);
    const estado = this.normalizeText(this.filtroEstado);

    return this.estudios.filter((estudio) => {
      const estadoEstudio = this.normalizeText(this.getEstadoLabel(estudio));
      const estadoRaw = this.normalizeText(estudio.estado);
      const coincideEstado =
        estado === 'todos' || estadoEstudio === estado || estadoRaw === estado;
      if (!coincideEstado) return false;
      if (!texto) return true;

      const searchable = [
        estudio.paciente,
        this.getHistoria(estudio),
        estudio.ci,
        estudio.tipo_estudio,
        estudio.medico,
        estudio.estudio_id,
        estudio.orden_id
      ]
        .map((value) => this.normalizeText(value))
        .join(' ');
      return searchable.includes(texto);
    });
  }

  get estadosDisponibles(): string[] {
    return [...new Set(this.estudios.map((estudio) => this.getEstadoLabel(estudio)))].sort((a, b) =>
      a.localeCompare(b, 'es')
    );
  }

  cargarEstudiosPendientes(): void {
    this.isLoading = true;
    this.loadError = '';

    const usuarioId = this.getUsuarioId();
    if (usuarioId === null) {
      this.isLoading = false;
      this.estudios = [];
      this.loadError = 'No se pudo identificar a la especialista de la sesión actual.';
      this.cdr.detectChanges();
      return;
    }

    this.http
      .get<UnknownRecord>(
        `${this.apiUrl}/estudios/pendientes-informe?estado=todos&usuario_id=${encodeURIComponent(usuarioId)}`
      )
      .subscribe({
        next: (res) => {
          this.isLoading = false;
          if (res['success'] === false) {
            this.estudios = [];
            this.loadError =
              this.valueToText(res['message']) || 'No se pudieron cargar los estudios.';
          } else {
            this.estudios = this.toEstudios(res['estudios']);
          }
          this.cdr.detectChanges();
        },
        error: (err) => {
          this.isLoading = false;
          this.estudios = [];
          this.loadError =
            err?.error?.message || 'No se pudieron cargar los estudios del especialista.';
          this.cdr.detectChanges();
        }
      });
  }

  limpiarFiltros(): void {
    this.filtroTexto = '';
    this.filtroEstado = 'todos';
  }

  seleccionarEstudio(estudio: EstudioEspecialistaItem): void {
    if (!this.puedeRedactar(estudio)) {
      this.showNotification('warning', 'Este informe no está disponible para edición.');
      return;
    }

    const esCorreccion = this.esInformeObservado(estudio);
    if (esCorreccion) this.cargarHallazgosPersistidosSiCorresponde(estudio);

    this.estudioSeleccionado = estudio;
    this.conclusionForm = esCorreccion ? this.valueToText(estudio.informe?.conclusion) : '';
    if (!esCorreccion) {
      this.sincronizarTextoAutomatico(this.hallazgosPorEstudio.get(estudio.estudio_id) ?? []);
    }
    this.notification = null;
    this.cdr.detectChanges();
  }

  cerrarModal(): void {
    if (this.isSaving) return;
    this.estudioSeleccionado = null;
    this.conclusionForm = '';
    this.cdr.detectChanges();
  }

  puedeRedactar(estudio: EstudioEspecialistaItem): boolean {
    if (estudio.informe) return this.esInformeObservado(estudio);

    const estado = `${this.normalizeText(estudio.estado)} ${this.normalizeText(estudio.estado_ui)}`;
    return ![
      'informado',
      'pendiente revision',
      'pendienterevision',
      'revision medica',
      'observado',
      'terminado',
      'aprobado',
      'completado',
      'finalizado'
    ].some((bloqueado) => estado.includes(bloqueado));
  }

  verDicom(estudio: EstudioEspecialistaItem): void {
    if (this.getRadiografias(estudio).length === 0) {
      this.showNotification(
        'warning',
        'Este estudio todavía no tiene imágenes DICOM disponibles.'
      );
      return;
    }

    this.cargarHallazgosPersistidosSiCorresponde(estudio);
    this.estudioVisor = estudio;
    this.hallazgosVisor = this.clonarHallazgos(
      this.hallazgosPorEstudio.get(estudio.estudio_id) ?? []
    );
    this.cdr.detectChanges();
  }

  cerrarVisor(): void {
    this.estudioVisor = null;
    this.hallazgosVisor = [];
    this.cdr.detectChanges();
  }

  actualizarHallazgosDesdeVisor(hallazgos: HallazgoDicom[]): void {
    const estudioId = this.estudioVisor?.estudio_id;
    if (!estudioId) return;

    const copia = this.clonarHallazgos(hallazgos);
    this.hallazgosPorEstudio.set(estudioId, copia);
    this.hallazgosVisor = this.clonarHallazgos(copia);

    if (this.estudioSeleccionado?.estudio_id === estudioId) {
      this.sincronizarTextoAutomatico(copia);
    }
    this.cdr.detectChanges();
  }

  abrirInformeDesdeVisor(): void {
    const estudio = this.estudioVisor;
    const informeYaAbierto =
      estudio !== null && this.estudioSeleccionado?.estudio_id === estudio.estudio_id;
    this.cerrarVisor();
    if (estudio && !informeYaAbierto) this.seleccionarEstudio(estudio);
  }

  guardarInforme(): void {
    if (!this.estudioSeleccionado || !this.conclusionForm.trim()) {
      this.showNotification('warning', 'Redacte una conclusión antes de enviar el informe.');
      return;
    }
    if (!this.puedeRedactar(this.estudioSeleccionado)) {
      this.showNotification('warning', 'Este informe ya no está disponible para edición.');
      return;
    }
    if (this.conclusionForm.length > 10000) {
      this.showNotification('warning', 'El informe no puede superar los 10.000 caracteres.');
      return;
    }

    const usuarioId = this.getUsuarioId();
    if (usuarioId === null) {
      this.showNotification('error', 'No se pudo identificar al especialista de la sesión actual.');
      return;
    }

    this.isSaving = true;
    this.notification = null;
    const informeId = Number(this.estudioSeleccionado.informe?.informe_id);
    const esCorreccion =
      this.esInformeObservado(this.estudioSeleccionado) &&
      Number.isInteger(informeId) &&
      informeId > 0;
    const payload = {
      estudio_id: this.estudioSeleccionado.estudio_id,
      usuario_id: usuarioId,
      conclusion: this.conclusionForm.trim(),
      hallazgos: this.getHallazgosPayload(this.estudioSeleccionado.estudio_id)
    };

    const request = esCorreccion
      ? this.http.put<UnknownRecord>(`${this.apiUrl}/informes/${informeId}`, payload)
      : this.http.post<UnknownRecord>(`${this.apiUrl}/informes`, payload);

    request.subscribe({
      next: (res) => {
        this.isSaving = false;
        if (res['success'] === false) {
          this.showNotification(
            'error',
            this.valueToText(res['message']) || 'No se pudo guardar el informe.'
          );
          return;
        }

        if (this.estudioSeleccionado) {
          this.hallazgosPorEstudio.delete(this.estudioSeleccionado.estudio_id);
        }
        this.estudioSeleccionado = null;
        this.conclusionForm = '';
        this.showNotification(
          'success',
          this.valueToText(res['message']) ||
            (esCorreccion
              ? 'Informe corregido y reenviado a revisión médica.'
              : 'Informe enviado a revisión médica.')
        );
        this.cargarEstudiosPendientes();
      },
      error: (err) => {
        this.isSaving = false;
        this.showNotification('error', err?.error?.message || 'Error al guardar el informe.');
      }
    });
  }

  descargarInformeWord(estudio: EstudioEspecialistaItem): void {
    const informeId = Number(estudio.informe?.informe_id);
    if (!Number.isInteger(informeId) || informeId <= 0 || this.downloadingInformeId !== null) {
      return;
    }

    const usuarioId = this.getUsuarioId();
    if (usuarioId === null) {
      this.showNotification('error', 'No se pudo identificar al especialista de la sesión actual.');
      return;
    }

    this.downloadingInformeId = informeId;
    this.http
      .get(`${this.apiUrl}/informes/${informeId}/word?usuario_id=${encodeURIComponent(usuarioId)}`, {
        responseType: 'blob'
      })
      .subscribe({
        next: (blob) => {
          this.downloadingInformeId = null;
          const objectUrl = URL.createObjectURL(blob);
          const anchor = document.createElement('a');
          const paciente =
            this.valueToText(estudio.paciente)
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .replace(/[^a-zA-Z0-9_-]+/g, '_')
              .replace(/^_+|_+$/g, '') || `estudio_${estudio.estudio_id}`;
          anchor.href = objectUrl;
          anchor.download = `informe_${paciente}.docx`;
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
          URL.revokeObjectURL(objectUrl);
          this.cdr.detectChanges();
        },
        error: (err) => {
          this.downloadingInformeId = null;
          this.showNotification(
            'error',
            err?.error?.message || 'No se pudo descargar el informe Word.'
          );
        }
      });
  }

  getAccionInformeLabel(estudio: EstudioEspecialistaItem): string {
    const estadoRevision = this.normalizeText(estudio.informe?.estado_revision);
    if (estadoRevision === 'observado') return 'Corregir informe';
    if (
      estadoRevision === 'pendiente' ||
      estadoRevision === 'pendiente revision' ||
      estadoRevision === 'pendienterevision'
    ) {
      return 'En revisión médica';
    }
    if (estadoRevision === 'terminado') return 'Informe terminado';
    if (estadoRevision === 'aprobado') return 'Informe aprobado';
    if (this.puedeRedactar(estudio)) return 'Redactar informe';

    const estado = `${this.normalizeText(estudio.estado)} ${this.normalizeText(estudio.estado_ui)}`;
    if (estado.includes('terminado')) return 'Informe terminado';
    if (estado.includes('aprobado')) return 'Informe aprobado';
    if (estado.includes('revision')) return 'En revisión médica';
    return 'Informe no editable';
  }

  getHistoria(estudio: EstudioEspecialistaItem): string {
    return (
      this.valueToText(estudio.historia_clinica ?? estudio.historia ?? estudio['paciente_id']) ||
      'Sin registro'
    );
  }

  getEstadoLabel(estudio: EstudioEspecialistaItem): string {
    const estadoUi = this.valueToText(estudio.estado_ui);
    if (estadoUi) return estadoUi;

    const estado = this.valueToText(estudio.estado);
    if (this.normalizeText(estado) === 'realizado') return 'Pendiente de informe';
    return estado || 'Pendiente de informe';
  }

  getEstadoClass(estudio: EstudioEspecialistaItem): string {
    const estado = this.normalizeText(this.getEstadoLabel(estudio));
    if (
      estado.includes('informado') ||
      estado.includes('completado') ||
      estado.includes('terminado') ||
      estado.includes('aprobado')
    ) {
      return 'completed';
    }
    if (estado.includes('proceso')) return 'processing';
    return 'pending';
  }

  getCantidadDicom(estudio: EstudioEspecialistaItem): number {
    const radiografias = this.getRadiografias(estudio);
    if (radiografias.length) return radiografias.length;
    const cantidad = Number(
      estudio.cantidad_imagenes ??
        estudio.cantidad_dicom ??
        estudio['cantidad_radiografias'] ??
        0
    );
    return Number.isFinite(cantidad) && cantidad > 0 ? cantidad : 0;
  }

  getCantidadHallazgosInforme(): number {
    const estudioId = this.estudioSeleccionado?.estudio_id;
    return estudioId ? (this.hallazgosPorEstudio.get(estudioId)?.length ?? 0) : 0;
  }

  trackByEstudio(_index: number, estudio: EstudioEspecialistaItem): number {
    return estudio.estudio_id;
  }

  @HostListener('document:keydown', ['$event'])
  handleKeyboard(event: KeyboardEvent): void {
    // El visor compartido es el único responsable del teclado mientras está abierto.
    // defaultPrevented cubre la carrera en la que el hijo procesa Escape y se cierra
    // antes de que este listener global alcance a ejecutarse.
    if (event.defaultPrevented || this.estudioVisor) return;
    if (event.key === 'Escape' && this.estudioSeleccionado && !this.isSaving) {
      this.cerrarModal();
    }
  }

  private sincronizarTextoAutomatico(hallazgos: HallazgoDicom[]): void {
    const manualText = this.removeAutomaticReportBlock(this.conclusionForm);
    this.autoReportTruncated = false;
    if (hallazgos.length === 0) {
      this.conclusionForm = manualText;
      return;
    }

    const separator = manualText && !manualText.endsWith('\n') ? '\n\n' : '';
    const prefix = `${manualText}${separator}${this.autoReportStart}\n`;
    const suffix = `\n${this.autoReportEnd}`;
    const available = 10000 - prefix.length - suffix.length;
    if (available <= 0) {
      this.conclusionForm = manualText.slice(0, 10000);
      this.autoReportTruncated = true;
      return;
    }

    const lines: string[] = [];
    for (const hallazgo of hallazgos) {
      const line = `• ${hallazgo.texto}`;
      const candidate = [...lines, line].join('\n');
      if (candidate.length > available) {
        this.autoReportTruncated = true;
        break;
      }
      lines.push(line);
    }

    const omitted = hallazgos.length - lines.length;
    if (omitted > 0) {
      const warning = `• ${omitted} hallazgo(s) adicional(es) se enviarán como datos estructurados.`;
      const candidate = [...lines, warning].join('\n');
      if (candidate.length <= available) lines.push(warning);
    }
    this.conclusionForm = `${prefix}${lines.join('\n')}${suffix}`;
  }

  private removeAutomaticReportBlock(value: string): string {
    const start = value.indexOf(this.autoReportStart);
    if (start < 0) return value;
    const end = value.indexOf(this.autoReportEnd, start + this.autoReportStart.length);
    if (end < 0) return value;
    const generatedSeparator = start >= 2 && value.slice(start - 2, start) === '\n\n' ? 2 : 0;
    return `${value.slice(0, start - generatedSeparator)}${value.slice(end + this.autoReportEnd.length)}`;
  }

  private getHallazgosPayload(estudioId: number): HallazgoDicom[] {
    return this.clonarHallazgos(this.hallazgosPorEstudio.get(estudioId) ?? []);
  }

  private cargarHallazgosPersistidosSiCorresponde(estudio: EstudioEspecialistaItem): void {
    if (!this.esInformeObservado(estudio) || this.hallazgosPorEstudio.has(estudio.estudio_id)) return;
    this.hallazgosPorEstudio.set(
      estudio.estudio_id,
      this.clonarHallazgos(estudio.informe?.hallazgos ?? [])
    );
  }

  private clonarHallazgos(hallazgos: HallazgoDicom[]): HallazgoDicom[] {
    return hallazgos.map((hallazgo) => ({
      tipo: hallazgo.tipo,
      texto: this.valueToText(hallazgo.texto) || 'Hallazgo registrado',
      ...(this.valueToText(hallazgo.nota) ? { nota: this.valueToText(hallazgo.nota) } : {}),
      radiografia_id:
        Number.isInteger(Number(hallazgo.radiografia_id)) && Number(hallazgo.radiografia_id) > 0
          ? Number(hallazgo.radiografia_id)
          : null,
      coordenadas: Array.isArray(hallazgo.coordenadas)
        ? hallazgo.coordenadas
            .filter((point): point is number[] => Array.isArray(point))
            .map((point) => [...point])
        : [],
      medicion: this.isRecord(hallazgo.medicion)
        ? Object.fromEntries(
            Object.entries(hallazgo.medicion).filter(
              (entry): entry is [string, number | string] =>
                typeof entry[1] === 'number' || typeof entry[1] === 'string'
            )
          )
        : {}
    }));
  }

  private getRadiografias(estudio: EstudioEspecialistaItem): RadiografiaEstudio[] {
    const raw = estudio.radiografias ?? estudio.imagenes;
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is RadiografiaEstudio => this.isRecord(item));
  }

  private toEstudios(value: unknown): EstudioEspecialistaItem[] {
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is EstudioEspecialistaItem => {
      if (!this.isRecord(item)) return false;
      const id = Number(item['estudio_id']);
      return Number.isFinite(id);
    });
  }

  private esInformeObservado(estudio: EstudioEspecialistaItem): boolean {
    return this.normalizeText(estudio.informe?.estado_revision) === 'observado';
  }

  private getUsuarioId(): number | null {
    const usuario = this.getUsuarioLocal();
    const usuarioId = Number(usuario?.['usuario_id'] ?? usuario?.['id']);
    return Number.isInteger(usuarioId) && usuarioId > 0 ? usuarioId : null;
  }

  private getUsuarioLocal(): UnknownRecord | null {
    const raw = localStorage.getItem('usuario');
    if (!raw) return null;
    try {
      const value: unknown = JSON.parse(raw);
      return this.isRecord(value) ? value : null;
    } catch {
      return null;
    }
  }

  private isRecord(value: unknown): value is UnknownRecord {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  private valueToText(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      return String(value).trim();
    }
    return '';
  }

  private normalizeText(value: unknown): string {
    return this.valueToText(value)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\^/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLocaleLowerCase('es');
  }

  private showNotification(type: NotificationType, message: string, duration = 6000): void {
    if (this.notificationTimer) clearTimeout(this.notificationTimer);
    this.notification = { type, message };
    this.cdr.detectChanges();

    if (duration > 0) {
      this.notificationTimer = setTimeout(() => {
        this.notification = null;
        this.notificationTimer = null;
        this.cdr.detectChanges();
      }, duration);
    }
  }
}
