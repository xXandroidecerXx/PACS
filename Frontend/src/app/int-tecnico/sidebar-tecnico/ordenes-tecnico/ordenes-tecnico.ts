import { ChangeDetectorRef, Component, ElementRef, OnInit, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { Observable, catchError, forkJoin, map, of } from 'rxjs';
import { NumbersOnlyDirective } from '../../../shared/directives';

type NotificationType = 'success' | 'error' | 'warning' | 'info';
type UnknownRecord = Record<string, unknown>;

interface OrdenPendiente {
  orden_id: number;
  fecha?: string;
  tipo_estudio?: string;
  diagnostico?: string;
  estado?: string;
  paciente?: string;
  medico?: string;
  historia?: string | number;
  ci?: string | number;
  [key: string]: unknown;
}

interface MetadataEntry {
  label: string;
  value: string;
}

type DicomFileStatus = 'pending' | 'analyzing' | 'success' | 'error';

interface DicomFileAnalysis {
  id: number;
  file: File;
  status: DicomFileStatus;
  error: string;
  metadata: UnknownRecord;
  metadataEntries: MetadataEntry[];
  match: UnknownRecord | null;
  candidates: UnknownRecord[];
  warnings: string[];
  identificationSafe: boolean;
  identityBlocked: boolean;
  duplicateBlocked: boolean;
  safe: boolean;
  blocked: boolean;
  requiresConfirmation: boolean;
  payload: UnknownRecord;
}

@Component({
  selector: 'app-ordenes-tecnico',
  standalone: true,
  imports: [CommonModule, FormsModule, NumbersOnlyDirective],
  templateUrl: './ordenes-tecnico.html',
  styleUrls: ['./ordenes-tecnico.scss']
})
export class OrdenesTecnico implements OnInit {
  private readonly apiUrl = ['localhost', '127.0.0.1'].includes(window.location.hostname)
    ? 'http://127.0.0.1:5000/api'
    : 'https://api.varnetta.com/api';
  private notificationTimer: ReturnType<typeof setTimeout> | null = null;
  private confirmacionBase = false;
  private analysisRequestId = 0;
  private orderRequestId = 0;
  private nextFileId = 0;

  @ViewChild('dicomInput') dicomInput?: ElementRef<HTMLInputElement>;

  ordenesPendientes: OrdenPendiente[] = [];
  isLoading = true;
  isLoadingOrder = false;

  busquedaHistoria = '';
  busquedaCi = '';
  busquedaNombre = '';

  ordenData: any = null;

  formato = '';
  proyeccion = '';
  camaFact = '';
  servicio = '';
  modalidad = '';
  tecnicoNombre = '';

  notification: { type: NotificationType; message: string } | null = null;
  isUploading = false;
  isAnalyzing = false;
  selectedFiles: File[] = [];
  archivosDicom: DicomFileAnalysis[] = [];
  analisisCompleto = false;
  analysisError = '';
  metadata: UnknownRecord = {};
  metadataEntries: MetadataEntry[] = [];
  coincidencia: UnknownRecord | null = null;
  candidatos: UnknownRecord[] = [];
  advertencias: string[] = [];
  identificacionSegura = false;
  coincidenciaSegura = false;
  analisisBloqueado = false;
  bloqueoSoloPorDuplicado = false;
  requiereConfirmacion = false;
  confirmMismatch = false;

  constructor(private http: HttpClient, private cdr: ChangeDetectorRef) {}

  ngOnInit(): void {
    const usuario = this.getUsuarioLocal();
    if (usuario) {
      this.tecnicoNombre = [usuario['nombre'], usuario['apellido']]
        .filter((value) => Boolean(value))
        .join(' ');
    }
    this.cargarOrdenes();
  }

  get ordenesFiltradas(): OrdenPendiente[] {
    const historia = this.normalizarIdentificador(this.busquedaHistoria);
    const ci = this.normalizarIdentificador(this.busquedaCi);
    const nombre = this.normalizarTexto(this.busquedaNombre);

    return this.ordenesPendientes.filter((orden) => {
      const historiaOrden = this.normalizarIdentificador(
        this.getFirstValue(orden, ['historia', 'historia_clinica', 'paciente_id'])
      );
      const ciOrden = this.normalizarIdentificador(
        this.getFirstValue(orden, ['ci', 'cedula', 'documento'])
      );
      const nombreOrden = this.normalizarTexto(
        this.getFirstValue(orden, ['paciente', 'nombre_paciente', 'nombre'])
      );

      return (
        (!historia || historiaOrden === historia) &&
        (!ci || ciOrden === ci) &&
        (!nombre || nombreOrden.includes(nombre))
      );
    });
  }

  get hayFiltrosActivos(): boolean {
    return Boolean(
      this.busquedaHistoria.trim() || this.busquedaCi.trim() || this.busquedaNombre.trim()
    );
  }

  get puedeGuardar(): boolean {
    return Boolean(
      this.ordenData &&
        this.selectedFiles.length > 0 &&
        this.archivosDicom.length === this.selectedFiles.length &&
        this.archivosDicom.every((item) => item.status === 'success') &&
        this.analisisCompleto &&
        !this.analysisError &&
        !this.analisisBloqueado &&
        !this.isAnalyzing &&
        !this.isUploading &&
        (!this.requiereConfirmacion || this.confirmMismatch)
    );
  }

  /** Compatibilidad de lectura con vistas o pruebas que todavía esperan un solo archivo. */
  get selectedFile(): File | null {
    return this.selectedFiles[0] ?? null;
  }

  get textoBotonRegistro(): string {
    if (this.isUploading) return 'Registrando…';
    const cantidad = this.selectedFiles.length;
    return `Registrar estudio y ${cantidad || ''} DICOM`.replace(' y  DICOM', ' y DICOM');
  }

  cargarOrdenes(): void {
    this.isLoading = true;
    this.http.get<any>(`${this.apiUrl}/ordenes`).subscribe({
      next: (res) => {
        this.isLoading = false;
        this.ordenesPendientes = res?.success && Array.isArray(res.ordenes) ? res.ordenes : [];
        if (!res?.success) {
          this.showNotification('error', res?.message || 'No se pudieron cargar las órdenes pendientes.');
        }
        this.cdr.detectChanges();
      },
      error: (err) => {
        this.isLoading = false;
        this.showNotification(
          'error',
          err?.error?.message || 'Error al cargar las órdenes pendientes.'
        );
      }
    });
  }

  limpiarBusquedas(): void {
    this.busquedaHistoria = '';
    this.busquedaCi = '';
    this.busquedaNombre = '';
  }

  seleccionarOrden(ordenId: number, preservarDicom = true): void {
    if (!Number.isFinite(Number(ordenId))) return;

    const requestId = ++this.orderRequestId;
    this.isLoadingOrder = true;
    this.ordenData = null;
    this.confirmMismatch = false;
    if (!preservarDicom) this.limpiarDicom();
    this.cdr.detectChanges();

    this.http.get<any>(`${this.apiUrl}/ordenes/${ordenId}`).subscribe({
      next: (res) => {
        if (requestId !== this.orderRequestId) return;
        this.isLoadingOrder = false;
        if (res?.success) {
          this.ordenData = res;
          this.actualizarConfirmacionParaOrden();
          this.showNotification('success', `Orden N.º ${ordenId} cargada correctamente.`);
        } else {
          this.showNotification('error', res?.message || 'No se pudo cargar la orden.');
        }
        this.cdr.detectChanges();
      },
      error: (err) => {
        if (requestId !== this.orderRequestId) return;
        this.isLoadingOrder = false;
        this.showNotification(
          'error',
          err?.error?.message || 'Error al cargar los detalles de la orden.'
        );
      }
    });
  }

  seleccionarCandidato(candidato: UnknownRecord): void {
    const ordenId = this.getCandidatoOrdenId(candidato);
    if (ordenId === null) {
      this.showNotification('error', 'El candidato no contiene un número de orden válido.');
      return;
    }
    this.seleccionarOrden(ordenId, true);
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    if (!files.length) return;

    // Una nueva selección reemplaza el lote anterior. Las respuestas que sigan
    // llegando de ese lote se descartan mediante analysisRequestId.
    this.orderRequestId++;
    this.isLoadingOrder = false;
    this.selectedFiles = files;
    this.archivosDicom = files.map((file) => this.crearArchivoPendiente(file));
    this.reiniciarResumenAnalisis();
    input.value = '';
    this.analizarArchivosSeleccionados();
  }

  quitarArchivo(index: number): void {
    if (this.isAnalyzing || this.isUploading) return;
    if (index < 0 || index >= this.archivosDicom.length) return;

    const [removed] = this.archivosDicom.splice(index, 1);
    this.selectedFiles = this.archivosDicom.map((item) => item.file);
    if (this.dicomInput) this.dicomInput.nativeElement.value = '';

    if (!this.archivosDicom.length) {
      this.reiniciarResumenAnalisis();
      this.showNotification('info', 'Se quitaron todos los archivos DICOM del lote.');
      return;
    }

    this.consolidarAnalisis();
    this.showNotification(
      this.analisisBloqueado ? 'error' : 'info',
      `Se quitó ${removed.file.name}. Quedan ${this.selectedFiles.length} DICOM en el lote.`
    );
  }

  quitarTodosLosArchivos(): void {
    if (this.isAnalyzing || this.isUploading) return;
    this.limpiarDicom();
    this.showNotification('info', 'Se vació el lote DICOM. Puede seleccionar otros archivos.');
  }

  trackByArchivo(_index: number, item: DicomFileAnalysis): number {
    return item.id;
  }

  private crearArchivoPendiente(file: File): DicomFileAnalysis {
    return {
      id: ++this.nextFileId,
      file,
      status: 'pending',
      error: '',
      metadata: {},
      metadataEntries: [],
      match: null,
      candidates: [],
      warnings: [],
      identificationSafe: false,
      identityBlocked: false,
      duplicateBlocked: false,
      safe: false,
      blocked: false,
      requiresConfirmation: false,
      payload: {}
    };
  }

  private analizarArchivosSeleccionados(): void {
    if (!this.archivosDicom.length) return;

    const requestId = ++this.analysisRequestId;
    this.isAnalyzing = true;
    this.analysisError = '';
    this.archivosDicom = this.archivosDicom.map((item) => ({
      ...item,
      status: 'analyzing',
      error: ''
    }));
    const cantidad = this.archivosDicom.length;
    this.showNotification(
      'info',
      `Analizando ${cantidad} ${cantidad === 1 ? 'archivo DICOM' : 'archivos DICOM'} y buscando la orden…`,
      0
    );

    forkJoin(this.archivosDicom.map((item) => this.analizarArchivo(item))).subscribe({
      next: (results) => {
        if (requestId !== this.analysisRequestId) return;
        this.isAnalyzing = false;
        this.archivosDicom = results;
        this.selectedFiles = results.map((item) => item.file);
        this.consolidarAnalisis();
        this.cdr.detectChanges();
      },
      error: () => {
        // Cada solicitud transforma su error en un resultado individual. Este
        // fallback solo cubre un fallo inesperado del flujo combinado.
        if (requestId !== this.analysisRequestId) return;
        this.isAnalyzing = false;
        this.analisisCompleto = true;
        this.analysisError = 'No se pudo completar el análisis del lote DICOM.';
        this.showNotification('error', this.analysisError, 0);
      }
    });
  }

  private analizarArchivo(item: DicomFileAnalysis): Observable<DicomFileAnalysis> {
    const formData = new FormData();
    formData.append('file', item.file, item.file.name);

    return this.http.post<any>(`${this.apiUrl}/dicom/analyze`, formData).pipe(
      map((res) => {
        if (res?.success === false) {
          return {
            ...item,
            status: 'error' as const,
            error: res?.message || 'No se pudo analizar el archivo DICOM.'
          };
        }

        const payload: UnknownRecord = this.asRecord(res?.analysis) ?? this.asRecord(res) ?? {};
        const metadata =
          this.asRecord(payload['metadata']) ?? this.asRecord(payload['dicom_metadata']) ?? {};
        const match =
          this.asRecord(payload['match']) ??
          this.asRecord(payload['matched_order']) ??
          this.asRecord(payload['candidate']);
        const identificationPayload = this.asRecord(payload['identification_match']);
        const identificationMatch = identificationPayload ?? match;
        const candidates = this.asRecordArray(payload['candidates'] ?? payload['matches']);
        let warnings = this.extraerAdvertencias(payload, identificationMatch);
        const duplicate = this.asRecord(payload['duplicate']);
        const duplicateReason = this.valueToText(duplicate?.['reason']);
        if (duplicateReason) warnings = this.uniqueStrings([duplicateReason, ...warnings]);
        const duplicateBlocked = Boolean(duplicate);
        const identityBlocked = identificationPayload
          ? this.toBoolean(identificationMatch?.['blocking'])
          : !duplicateBlocked && this.toBoolean(match?.['blocking'] ?? payload['blocking']);
        const identificationSafe =
          !identityBlocked && this.esCoincidenciaSegura(payload, identificationMatch, candidates);
        const blocked = duplicateBlocked || identityBlocked;
        const safe = !blocked && identificationSafe;
        const requiresConfirmation =
          !identificationSafe ||
          this.toBoolean(payload['requires_confirmation']) ||
          this.toBoolean(identificationMatch?.['requires_confirmation']);

        return {
          ...item,
          status: 'success' as const,
          error: '',
          metadata,
          metadataEntries: this.buildMetadataEntries(metadata),
          match: identificationMatch,
          candidates,
          warnings,
          identificationSafe,
          identityBlocked,
          duplicateBlocked,
          safe,
          blocked,
          requiresConfirmation,
          payload
        };
      }),
      catchError((err) =>
        of({
          ...item,
          status: 'error' as const,
          error: this.mensajeErrorHttp(
            err,
            'No se pudieron leer los metadatos de este archivo DICOM.'
          )
        })
      )
    );
  }

  private consolidarAnalisis(): void {
    this.reiniciarResumenAnalisis();
    this.analisisCompleto =
      this.archivosDicom.length > 0 &&
      this.archivosDicom.every((item) => item.status === 'success' || item.status === 'error');

    const correctos = this.archivosDicom.filter((item) => item.status === 'success');
    const fallidos = this.archivosDicom.filter((item) => item.status === 'error');
    if (fallidos.length) {
      this.analysisError = `${fallidos.length} de ${this.archivosDicom.length} ${
        fallidos.length === 1 ? 'archivo no pudo' : 'archivos no pudieron'
      } analizarse. Quite o reemplace ${fallidos.length === 1 ? 'ese archivo' : 'esos archivos'}.`;
    }

    if (!correctos.length) {
      this.showNotification(
        'error',
        this.analysisError || 'Ningún archivo del lote pudo analizarse como DICOM.',
        0
      );
      return;
    }

    this.metadata = correctos[0].metadata;
    this.metadataEntries = correctos[0].metadataEntries;
    this.candidatos = this.combinarCandidatos(correctos);

    const propuestas = correctos
      .map((item) => ({ item, ordenId: item.match ? this.getCandidatoOrdenId(item.match) : null }))
      .filter((entry): entry is { item: DicomFileAnalysis; ordenId: number } => entry.ordenId !== null);
    const ordenIds = new Set(propuestas.map((entry) => entry.ordenId));
    const patientIds = new Set(
      correctos
        .map((item) =>
          this.normalizarIdentificadorPaciente(
            this.findMetadataValueIn(item.metadata, [
              'PatientID',
              'patient_id',
              '00100020',
              'historia_clinica',
              'ci'
            ])
          )
        )
        .filter(Boolean)
    );
    const accessionNumbers = new Set(
      correctos
        .map((item) =>
          this.normalizarIdentificador(
            this.findMetadataValueIn(item.metadata, [
              'AccessionNumber',
              'accession_number',
              '00080050'
            ])
          )
        )
        .filter(Boolean)
    );
    const patientNames = new Set(
      correctos
        .map((item) =>
          this.normalizarNombreIdentidad(
            this.findMetadataValueIn(item.metadata, [
              'PatientName',
              'patient_name',
              '00100010'
            ])
          )
        )
        .filter(Boolean)
    );

    const conflictos: string[] = [];
    if (ordenIds.size > 1) {
      conflictos.push(
        `Los archivos proponen órdenes diferentes (${[...ordenIds]
          .map((id) => `N.º ${id}`)
          .join(', ')}). Sepárelos en lotes distintos.`
      );
    }
    if (patientIds.size > 1) {
      conflictos.push(
        'Los archivos contienen Patient ID distintos y no pueden registrarse en una misma orden.'
      );
    }
    if (accessionNumbers.size > 1) {
      conflictos.push(
        'Los archivos contienen números de acceso distintos y parecen pertenecer a órdenes diferentes.'
      );
    }
    if (patientNames.size > 1) {
      conflictos.push(
        'Los nombres de paciente de los archivos no coinciden. Revise el lote antes de continuar.'
      );
    }

    this.coincidencia =
      (ordenIds.size === 1
        ? propuestas.find((entry) => entry.ordenId === [...ordenIds][0])?.item.match
        : null) ??
      correctos.find((item) => item.match)?.match ??
      null;
    this.advertencias = this.uniqueStrings([
      ...correctos.flatMap((item) => item.warnings),
      ...conflictos
    ]);
    this.analisisBloqueado = correctos.some((item) => item.blocked) || conflictos.length > 0;
    this.bloqueoSoloPorDuplicado = Boolean(
      correctos.some((item) => item.duplicateBlocked) &&
        !correctos.some((item) => item.identityBlocked) &&
        conflictos.length === 0
    );

    const todosProponenMismaOrden =
      ordenIds.size === 1 && propuestas.length === correctos.length;
    this.identificacionSegura = Boolean(
      !fallidos.length &&
        conflictos.length === 0 &&
        todosProponenMismaOrden &&
        correctos.every((item) => item.identificationSafe)
    );
    this.coincidenciaSegura = Boolean(
      this.identificacionSegura &&
        !this.analisisBloqueado &&
        correctos.every((item) => item.safe)
    );
    this.confirmacionBase =
      !this.coincidenciaSegura || correctos.some((item) => item.requiresConfirmation);
    this.requiereConfirmacion = this.confirmacionBase;
    this.autocompletarDesdeArchivos(correctos);
    this.actualizarConfirmacionParaOrden();

    if (fallidos.length) {
      this.showNotification('error', this.analysisError, 0);
      return;
    }
    const ordenId = ordenIds.size === 1 ? [...ordenIds][0] : null;
    if (
      this.identificacionSegura &&
      ordenId !== null &&
      Number(this.ordenData?.orden?.orden_id) !== ordenId
    ) {
      this.seleccionarOrden(ordenId, true);
    }
    if (this.analisisBloqueado) {
      if (this.bloqueoSoloPorDuplicado) {
        const mensajeBusqueda = this.identificacionSegura && ordenId !== null
          ? `Se identificó la orden N.º ${ordenId}. Puede consultar sus datos, pero este DICOM no puede registrarse porque ya corresponde a otro registro.`
          : this.candidatos.length
            ? `La búsqueda encontró ${this.candidatos.length} ${this.candidatos.length === 1 ? 'orden candidata' : 'órdenes candidatas'}. Seleccione la correcta para consultar sus datos; el DICOM duplicado no podrá registrarse.`
            : 'La búsqueda no encontró una orden identificable y el DICOM duplicado no puede registrarse.';
        this.showNotification('warning', mensajeBusqueda, 0);
        return;
      }
      const archivoBloqueado = correctos.find((item) => item.blocked);
      const detalle = archivoBloqueado?.warnings[0] ?? conflictos[0];
      const mensaje = detalle
        ? `${archivoBloqueado ? `${archivoBloqueado.file.name}: ` : ''}${detalle}`
        : 'El lote mezcla archivos incompatibles o contiene un DICOM bloqueado. Revise la lista.';
      this.showNotification(
        'error',
        mensaje,
        0
      );
      return;
    }

    if (this.coincidenciaSegura && ordenId !== null) {
      const cantidad = correctos.length;
      this.showNotification(
        'success',
        `${cantidad === 1 ? 'El DICOM coincide' : 'Todos los DICOM coinciden'} con la orden N.º ${ordenId}.`,
        0
      );
      if (Number(this.ordenData?.orden?.orden_id) !== ordenId) {
        this.seleccionarOrden(ordenId, true);
      }
      return;
    }

    const message = this.candidatos.length
      ? 'El lote requiere revisión. Seleccione un candidato y confirme antes de registrar.'
      : 'No se encontró una coincidencia segura. Busque una orden y confirme la asociación.';
    this.showNotification('warning', message, 0);
  }

  private combinarCandidatos(items: DicomFileAnalysis[]): UnknownRecord[] {
    const result: UnknownRecord[] = [];
    const seen = new Set<string>();
    items.flatMap((item) => item.candidates).forEach((candidate) => {
      const ordenId = this.getCandidatoOrdenId(candidate);
      const key = ordenId !== null
        ? `order:${ordenId}`
        : `patient:${this.normalizarTexto(this.getCandidatoNombre(candidate))}:${this.getCandidatoDetalle(candidate)}`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push(candidate);
      }
    });
    return result;
  }

  private normalizarNombreIdentidad(value: unknown): string {
    return this.normalizarTexto(value)
      .split(' ')
      .filter(Boolean)
      .sort()
      .join(' ');
  }

  guardarEstudio(): void {
    if (!this.ordenData) {
      this.showNotification('error', 'Seleccione una orden pendiente.');
      return;
    }
    if (!this.selectedFiles.length) {
      this.showNotification('error', 'Seleccione uno o más archivos DICOM.');
      return;
    }
    if (!this.analisisCompleto || this.analysisError) {
      this.showNotification(
        'error',
        'Todos los DICOM deben analizarse correctamente antes de registrarlos.'
      );
      return;
    }
    if (this.analisisBloqueado) {
      this.showNotification('error', 'El análisis detectó un conflicto que no puede confirmarse manualmente.');
      return;
    }
    if (this.requiereConfirmacion && !this.confirmMismatch) {
      this.showNotification('warning', 'Confirme la asociación entre los DICOM y la orden.');
      return;
    }

    const usuario = this.getUsuarioLocal();
    const usuarioId = usuario?.['usuario_id'] ?? usuario?.['id'];
    if (usuarioId === null || usuarioId === undefined || String(usuarioId).trim() === '') {
      this.showNotification('error', 'No se pudo identificar al técnico de la sesión actual.');
      return;
    }

    const formData = new FormData();
    this.selectedFiles.forEach((file) => formData.append('files', file, file.name));
    formData.append('orden_id', String(this.ordenData.orden.orden_id));
    formData.append('usuario_id', String(usuarioId));
    formData.append('formato', this.formato.trim());
    formData.append('proyeccion', this.proyeccion.trim());
    formData.append('camaFact', this.camaFact.trim());
    formData.append('servicio', this.servicio.trim());
    formData.append('confirm_mismatch', String(this.requiereConfirmacion && this.confirmMismatch));
    if (usuario?.['tecnico_id'] !== null && usuario?.['tecnico_id'] !== undefined) {
      formData.append('tecnico_id', String(usuario['tecnico_id']));
    }

    this.isUploading = true;
    const cantidad = this.selectedFiles.length;
    this.showNotification(
      'info',
      `Registrando el estudio y ${cantidad} ${cantidad === 1 ? 'archivo DICOM' : 'archivos DICOM'}…`,
      0
    );

    this.http.post<any>(`${this.apiUrl}/dicom/register`, formData).subscribe({
      next: (res) => {
        this.isUploading = false;
        if (res?.success === false) {
          this.showNotification('error', res?.message || 'No se pudo registrar el estudio.');
          return;
        }

        this.showNotification(
          'success',
          res?.message ||
            `Estudio y ${cantidad} ${cantidad === 1 ? 'DICOM registrado' : 'DICOM registrados'} correctamente.`
        );
        this.reiniciarFormulario();
        this.cargarOrdenes();
      },
      error: (err) => {
        this.isUploading = false;
        const validation = this.asRecord(err?.error?.validation);
        if (validation && this.toBoolean(validation['blocked'])) {
          this.analisisBloqueado = true;
          this.requiereConfirmacion = false;
          this.confirmMismatch = false;
          this.advertencias = this.uniqueStrings([
            ...this.advertencias,
            ...this.textArray(validation['blocking_reasons']),
            ...this.textArray(validation['warnings'])
          ]);
        } else if (this.toBoolean(err?.error?.requires_confirmation)) {
          this.requiereConfirmacion = true;
          this.confirmacionBase = true;
          this.confirmMismatch = false;
          this.advertencias = this.uniqueStrings([
            ...this.advertencias,
            ...this.textArray(validation?.['warnings']),
            ...this.textArray(validation?.['reasons'])
          ]);
        }
        this.showNotification(
          this.requiereConfirmacion && !this.analisisBloqueado ? 'warning' : 'error',
          this.mensajeErrorHttp(err, 'Error al registrar el estudio y los archivos DICOM.')
        );
      }
    });
  }

  getCandidatoOrdenId(candidato: UnknownRecord): number | null {
    const ordenAnidada = this.asRecord(candidato['orden']);
    const raw =
      this.getFirstValue(candidato, ['orden_id', 'order_id', 'orderId', 'id']) ??
      this.getFirstValue(candidato, ['recommended_order_id', 'recommendedOrderId']) ??
      (ordenAnidada
          ? this.getFirstValue(ordenAnidada, ['orden_id', 'order_id', 'orderId', 'id'])
          : null);
    if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
    const text = String(raw).trim();
    if (!text) return null;
    const value = Number(text);
    return Number.isInteger(value) && value > 0 ? value : null;
  }

  getCandidatoNombre(candidato: UnknownRecord): string {
    const paciente = this.asRecord(candidato['patient'] ?? candidato['paciente']);
    const ownName =
      this.valueToText(
        this.getFirstValue(candidato, ['paciente_nombre', 'patient_name', 'nombre_paciente', 'nombre'])
      ) ||
      (paciente
        ? this.valueToText(this.getFirstValue(paciente, ['nombre_completo', 'nombre', 'name']))
        : '');
    if (ownName) return ownName;

    const ordenId = this.getCandidatoOrdenId(candidato);
    const detalle = this.candidatos.find(
      (item) => item !== candidato && this.getCandidatoOrdenId(item) === ordenId
    );
    return detalle ? this.getCandidatoNombre(detalle) : 'Paciente sin nombre';
  }

  getCandidatoDetalle(candidato: UnknownRecord): string {
    const paciente = this.asRecord(candidato['patient'] ?? candidato['paciente']);
    const historia = this.valueToText(
      this.getFirstValue(candidato, ['historia', 'historia_clinica', 'patient_id']) ??
        (paciente
          ? this.getFirstValue(paciente, ['historia', 'historia_clinica', 'patient_id'])
          : null)
    );
    const ci = this.valueToText(
      this.getFirstValue(candidato, ['ci', 'documento', 'cedula']) ??
        (paciente ? this.getFirstValue(paciente, ['ci', 'documento', 'cedula']) : null)
    );
    return [historia ? `HC ${historia}` : '', ci ? `CI ${ci}` : ''].filter(Boolean).join(' · ');
  }

  isCandidatoSeleccionado(candidato: UnknownRecord): boolean {
    return this.getCandidatoOrdenId(candidato) === Number(this.ordenData?.orden?.orden_id);
  }

  private reiniciarFormulario(): void {
    this.ordenData = null;
    this.formato = '';
    this.proyeccion = '';
    this.camaFact = '';
    this.servicio = '';
    this.modalidad = '';
    this.limpiarDicom();
  }

  private limpiarDicom(): void {
    this.analysisRequestId++;
    this.orderRequestId++;
    this.isLoadingOrder = false;
    this.selectedFiles = [];
    this.archivosDicom = [];
    this.reiniciarResumenAnalisis();
    if (this.dicomInput) this.dicomInput.nativeElement.value = '';
  }

  private reiniciarResumenAnalisis(): void {
    this.isAnalyzing = false;
    this.analisisCompleto = false;
    this.analysisError = '';
    this.metadata = {};
    this.metadataEntries = [];
    this.coincidencia = null;
    this.candidatos = [];
    this.advertencias = [];
    this.identificacionSegura = false;
    this.coincidenciaSegura = false;
    this.analisisBloqueado = false;
    this.bloqueoSoloPorDuplicado = false;
    this.confirmacionBase = false;
    this.requiereConfirmacion = false;
    this.confirmMismatch = false;
    this.modalidad = '';
  }

  private actualizarConfirmacionParaOrden(): void {
    if (!this.analisisCompleto) {
      this.requiereConfirmacion = false;
      return;
    }
    if (this.analisisBloqueado) {
      this.requiereConfirmacion = false;
      this.confirmMismatch = false;
      return;
    }

    const seleccionada = Number(this.ordenData?.orden?.orden_id);
    const propuesta = this.coincidencia ? this.getCandidatoOrdenId(this.coincidencia) : null;
    const distinta = Number.isFinite(seleccionada) && propuesta !== null && seleccionada !== propuesta;
    const sinCoincidencia = propuesta === null;
    this.requiereConfirmacion = this.confirmacionBase || distinta || sinCoincidencia;

    if (distinta) {
      this.advertencias = this.uniqueStrings([
        ...this.advertencias,
        `La orden seleccionada (N.º ${seleccionada}) no coincide con la propuesta del lote DICOM (N.º ${propuesta}).`
      ]);
    }
  }

  private autocompletarDesdeArchivos(items: DicomFileAnalysis[]): void {
    const valuesFor = (aliases: string[]): string[] =>
      this.uniqueStrings(
        items
          .map((item) => this.findMetadataValueIn(item.metadata, aliases))
          .filter(Boolean)
      );
    const modalidad = valuesFor(['modality', 'modalidad', '00080060', 'dicom_modality']).join(
      ' / '
    );
    const proyeccion = valuesFor([
      'view_position',
      'viewposition',
      'projection',
      'proyeccion',
      '00185101'
    ]).join(' / ');
    const servicio = valuesFor([
      'service',
      'servicio',
      'institutional_department_name',
      'institutionaldepartmentname',
      'department_name',
      '00081040'
    ]).join(' / ');

    if (modalidad) this.modalidad = modalidad;
    if (proyeccion && !this.proyeccion.trim()) this.proyeccion = proyeccion;
    if (servicio && !this.servicio.trim()) this.servicio = servicio;
  }

  private findMetadataValueIn(metadata: UnknownRecord, aliases: string[]): string {
    const targets = new Set(aliases.map((alias) => this.normalizarClave(alias)));
    const visited = new Set<object>();

    const search = (value: unknown, depth: number): string => {
      if (!this.isRecord(value) || depth > 4 || visited.has(value)) return '';
      visited.add(value);

      for (const [key, child] of Object.entries(value)) {
        if (targets.has(this.normalizarClave(key))) {
          const text = this.valueToText(child);
          if (text) return text;
        }
      }
      for (const child of Object.values(value)) {
        const result = search(child, depth + 1);
        if (result) return result;
      }
      return '';
    };

    return search(metadata, 0);
  }

  private esCoincidenciaSegura(
    payload: UnknownRecord,
    match: UnknownRecord | null,
    candidates: UnknownRecord[]
  ): boolean {
    if (!match || this.getCandidatoOrdenId(match) === null) return false;
    if (this.toBoolean(payload['requires_confirmation']) || this.toBoolean(match['requires_confirmation'])) {
      return false;
    }

    if (
      this.toBoolean(match['auto_select_allowed'] ?? payload['auto_select_allowed']) &&
      !this.toBoolean(match['blocking'] ?? payload['blocking'])
    ) {
      return true;
    }

    const ids = new Set(
      candidates
        .map((candidate) => this.getCandidatoOrdenId(candidate))
        .filter((id): id is number => id !== null)
    );
    if (ids.size > 1) return false;

    const status = this.normalizarClave(
      this.valueToText(
        match['status'] ?? match['level'] ?? payload['match_status'] ?? payload['status']
      )
    );
    const confidenceRaw = match['confidence'] ?? payload['confidence'];
    const confidenceText = this.normalizarClave(this.valueToText(confidenceRaw));
    const confidenceNumber = Number(confidenceRaw);
    const confidence = Number.isFinite(confidenceNumber)
      ? confidenceNumber > 1
        ? confidenceNumber / 100
        : confidenceNumber
      : 0;
    const safeStatuses = new Set([
      'safe',
      'secure',
      'exact',
      'exactmatch',
      'matched',
      'uniquematch',
      'coincidenciaexacta',
      'coincidenciasegura'
    ]);
    const safeConfidence = new Set(['high', 'alta', 'exact', 'exacta', 'secure', 'segura']);

    return (
      this.toBoolean(match['safe'] ?? payload['safe_match']) ||
      safeStatuses.has(status) ||
      safeConfidence.has(confidenceText) ||
      confidence >= 0.9
    );
  }

  private extraerAdvertencias(
    payload: UnknownRecord,
    match: UnknownRecord | null
  ): string[] {
    const values = [
      payload['warnings'],
      payload['warning'],
      payload['reasons'],
      match?.['reasons'],
      match?.['warnings']
    ];
    const messages: string[] = [];
    values.forEach((value) => {
      if (Array.isArray(value)) {
        value.forEach((item) => {
          const text = this.valueToText(item);
          if (text) messages.push(text);
        });
      } else {
        const text = this.valueToText(value);
        if (text) messages.push(text);
      }
    });
    return this.uniqueStrings(messages);
  }

  private buildMetadataEntries(metadata: UnknownRecord): MetadataEntry[] {
    const preferred = [
      'PatientName',
      'patient_name',
      'PatientID',
      'patient_id',
      'AccessionNumber',
      'accession_number',
      'StudyDate',
      'study_date',
      'Modality',
      'modality',
      'ViewPosition',
      'view_position',
      'StudyDescription',
      'study_description',
      'StudyInstanceUID',
      'study_instance_uid',
      'SeriesInstanceUID',
      'series_instance_uid',
      'SOPInstanceUID',
      'sop_instance_uid'
    ];
    const entries = Object.entries(metadata)
      .map(([key, value]) => ({ key, value: this.valueToText(value) }))
      .filter((entry) => Boolean(entry.value));
    const preferredKeys = new Map(
      preferred.map((key, index) => [this.normalizarClave(key), index] as const)
    );

    return entries
      .sort((a, b) => {
        const aIndex = preferredKeys.get(this.normalizarClave(a.key)) ?? preferred.length;
        const bIndex = preferredKeys.get(this.normalizarClave(b.key)) ?? preferred.length;
        return aIndex - bIndex;
      })
      .slice(0, 16)
      .map((entry) => ({ label: this.metadataLabel(entry.key), value: entry.value }));
  }

  private metadataLabel(key: string): string {
    const labels: Record<string, string> = {
      patientname: 'Paciente DICOM',
      patientid: 'Patient ID',
      accessionnumber: 'N.º de acceso',
      studydate: 'Fecha del estudio',
      modality: 'Modalidad',
      viewposition: 'Proyección',
      studydescription: 'Descripción del estudio',
      studyinstanceuid: 'Study Instance UID',
      seriesinstanceuid: 'Series Instance UID',
      sopinstanceuid: 'SOP Instance UID'
    };
    const normalized = this.normalizarClave(key);
    if (labels[normalized]) return labels[normalized];
    return key
      .replace(/[_-]+/g, ' ')
      .replace(/([a-záéíóú])([A-Z])/g, '$1 $2')
      .replace(/^./, (letter) => letter.toUpperCase());
  }

  private valueToText(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      return String(value).trim();
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.valueToText(item)).filter(Boolean).join(', ');
    }
    if (this.isRecord(value)) {
      for (const key of ['value', 'Value', 'text', 'name', 'Alphabetic']) {
        if (key in value) {
          const text = this.valueToText(value[key]);
          if (text) return text;
        }
      }
    }
    return '';
  }

  private getUsuarioLocal(): UnknownRecord | null {
    const raw = localStorage.getItem('usuario');
    if (!raw) return null;
    try {
      return this.asRecord(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  private getFirstValue(record: UnknownRecord, keys: string[]): unknown {
    for (const key of keys) {
      if (record[key] !== null && record[key] !== undefined) return record[key];
    }
    return null;
  }

  private asRecord(value: unknown): UnknownRecord | null {
    return this.isRecord(value) ? value : null;
  }

  private asRecordArray(value: unknown): UnknownRecord[] {
    return Array.isArray(value) ? value.filter((item): item is UnknownRecord => this.isRecord(item)) : [];
  }

  private textArray(value: unknown): string[] {
    if (Array.isArray(value)) {
      return value.map((item) => this.valueToText(item)).filter(Boolean);
    }
    const text = this.valueToText(value);
    return text ? [text] : [];
  }

  private isRecord(value: unknown): value is UnknownRecord {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  private toBoolean(value: unknown): boolean {
    if (typeof value === 'boolean') return value;
    return ['true', '1', 'yes', 'si', 'sí'].includes(String(value ?? '').trim().toLowerCase());
  }

  private mensajeErrorHttp(err: any, fallback: string): string {
    const serverMessage =
      this.valueToText(err?.error?.message) ||
      (typeof err?.error === 'string' ? err.error.trim() : '');
    const detail = serverMessage ? ` ${serverMessage}` : '';

    switch (Number(err?.status)) {
      case 409:
        return `No se pudo registrar porque la orden o uno de los DICOM entró en conflicto.${detail} Actualice las órdenes y revise si el estudio ya fue registrado.`;
      case 422:
        return `El servidor rechazó uno o más archivos porque no son DICOM válidos o sus metadatos no corresponden a la orden.${detail}`;
      case 413:
        return `El lote supera el tamaño permitido por el servidor. Quite archivos o cargue un lote más pequeño.${detail}`;
      default:
        return serverMessage || fallback;
    }
  }

  private normalizarIdentificador(value: unknown): string {
    return String(value ?? '').trim().toLocaleLowerCase('es');
  }

  private normalizarIdentificadorPaciente(value: unknown): string {
    return String(value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase('es')
      .replace(/[^a-z0-9]/g, '');
  }

  private normalizarTexto(value: unknown): string {
    return String(value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\^/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLocaleLowerCase('es');
  }

  private normalizarClave(value: string): string {
    return this.normalizarTexto(value).replace(/[^a-z0-9]/g, '');
  }

  private uniqueStrings(values: string[]): string[] {
    return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
  }

  showNotification(type: NotificationType, message: string, duration = 5000): void {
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
