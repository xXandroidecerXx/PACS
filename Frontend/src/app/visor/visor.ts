import {
  AfterViewInit,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  ViewChild
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

import * as cornerstone from '@cornerstonejs/core';
import {
  internal as dicomImageLoaderInternal,
  wadors as dicomWebLoader,
  wadouri as dicomUriLoader
} from '@cornerstonejs/dicom-image-loader/imageLoader';
import * as cornerstoneTools from '@cornerstonejs/tools';

type UnknownRecord = Record<string, unknown>;

export type HallazgoDicomTipo =
  | 'longitud'
  | 'angulo'
  | 'roi_rectangular'
  | 'roi_eliptica'
  | 'valor_pixel'
  | 'anotacion';

export interface HallazgoDicom {
  tipo: HallazgoDicomTipo;
  texto: string;
  nota?: string;
  radiografia_id: number | null;
  coordenadas: number[][];
  medicion: Record<string, number | string>;
}

export interface VisorDicomRadiografia {
  radiografia_id?: number;
  /** Archivo DICOM local. El visor lo registra en el fileManager del loader compartido. */
  archivo?: Blob;
  url?: string;
  wado_url?: string;
  original_filename?: string;
  nombre_archivo?: string;
  ruta_archivo?: string;
  sop_instance_uid?: string;
  study_instance_uid?: string;
  series_instance_uid?: string;
  modality?: string;
  modalidad?: string;
  proyeccion?: string;
  view_position?: string;
  dicom_patient_name?: string;
  patient_name?: string;
  dicom_patient_id?: string;
  patient_id?: string;
  dicom_study_date?: string;
  study_date?: string;
  metadata?: UnknownRecord;
  [key: string]: unknown;
}

export interface VisorDicomEstudio {
  estudio_id: number;
  paciente?: string;
  historia?: string | number;
  historia_clinica?: string | number;
  tipo_estudio?: string;
  fecha_estudio?: string;
  proyeccion?: string;
  radiografias?: VisorDicomRadiografia[];
  imagenes?: VisorDicomRadiografia[];
  [key: string]: unknown;
}

interface ViewerImage {
  imageId: string;
  radiografia: VisorDicomRadiografia;
}

export type ViewerToolName =
  | 'WindowLevel'
  | 'Pan'
  | 'Zoom'
  | 'Length'
  | 'Angle'
  | 'RectangleROI'
  | 'EllipticalROI'
  | 'Probe'
  | 'ArrowAnnotate'
  | 'Eraser';

interface ViewerToolOption {
  name: ViewerToolName;
  label: string;
  shortLabel: string;
  icon:
    | 'window'
    | 'pan'
    | 'zoom'
    | 'length'
    | 'angle'
    | 'rectangle'
    | 'roi'
    | 'probe'
    | 'arrow'
    | 'eraser';
}

interface HallazgoVisor extends HallazgoDicom {
  annotationUid: string;
  imageIndex: number;
  persisted?: boolean;
}

interface AnnotationDialogState {
  title: string;
  toolLabel: string;
  imageNumber: number;
  editing: boolean;
  canRemove: boolean;
  save: (text: string) => void;
  remove: () => void;
  cancel: () => void;
}

interface ConfirmDialogState {
  title: string;
  message: string;
  confirmLabel: string;
  confirm: () => void;
}

@Component({
  selector: 'app-visor',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './visor.html',
  styleUrl: './visor.scss'
})
export class Visor implements AfterViewInit, OnChanges, OnDestroy {
  private static cornerstoneInitialization: Promise<void> | null = null;
  private static toolsRegistered = false;
  private static instanceSequence = 0;

  @Input({ required: true }) estudio!: VisorDicomEstudio;
  @Input() editable = false;
  @Input() hallazgos: HallazgoDicom[] = [];
  @Input() mostrarAccionInforme = false;
  @Input() etiquetaAccionInforme = 'Redactar informe';
  @Input() permitirAgregarArchivos = false;

  @Output() readonly cerrar = new EventEmitter<void>();
  @Output() readonly hallazgosChange = new EventEmitter<HallazgoDicom[]>();
  @Output() readonly accionInforme = new EventEmitter<void>();
  @Output() readonly archivosAgregados = new EventEmitter<File[]>();

  @ViewChild('dicomViewport') dicomViewport?: ElementRef<HTMLDivElement>;
  @ViewChild('dicomModal') dicomModal?: ElementRef<HTMLElement>;
  @ViewChild('annotationTextarea') annotationTextarea?: ElementRef<HTMLTextAreaElement>;
  @ViewChild('confirmCancelButton') confirmCancelButton?: ElementRef<HTMLButtonElement>;
  @ViewChild('localFileInput') localFileInput?: ElementRef<HTMLInputElement>;

  private readonly instanceId = ++Visor.instanceSequence;
  private readonly renderingEngineId = `sharedDicomRenderingEngine-${this.instanceId}`;
  private readonly viewportId = `SHARED_DICOM_VIEWPORT-${this.instanceId}`;
  private readonly toolGroupId = `SHARED_DICOM_TOOLS-${this.instanceId}`;
  private readonly apiUrl = ['localhost', '127.0.0.1'].includes(window.location.hostname)
    ? 'http://127.0.0.1:5000/api'
    : 'https://api.varnetta.com/api';
  private viewReady = false;
  private viewerRequestId = 0;
  private viewerStackInitialized = false;
  private lastEmittedHallazgosSignature: string | null = null;
  private annotationSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private readonly localFileIndices = new Set<number>();
  private readonly preventViewportContextMenu = (event: Event): void => event.preventDefault();
  private readonly focusViewportOnMouseDown = (): void => this.dicomViewport?.nativeElement.focus();

  viewerImages: ViewerImage[] = [];
  currentImageIndex = 0;
  isViewerLoading = true;
  viewerError = '';
  viewerWarning = '';
  imageErrors: Record<number, string> = {};
  activeViewerTool: ViewerToolName = 'Pan';
  hallazgosVisor: HallazgoVisor[] = [];
  isCinePlaying = false;
  isInverted = false;
  isFlippedHorizontal = false;
  isFlippedVertical = false;
  viewerRotation = 0;
  isFullscreen = false;
  isDraggingFiles = false;
  annotationDialog: AnnotationDialogState | null = null;
  confirmDialog: ConfirmDialogState | null = null;
  annotationDraft = '';

  readonly viewerTools: ViewerToolOption[] = [
    { name: 'WindowLevel', label: 'Ventana / nivel', shortLabel: 'V/N', icon: 'window' },
    { name: 'Pan', label: 'Desplazar', shortLabel: 'Pan', icon: 'pan' },
    { name: 'Zoom', label: 'Zoom', shortLabel: 'Zoom', icon: 'zoom' },
    { name: 'Length', label: 'Longitud', shortLabel: 'Longitud', icon: 'length' },
    { name: 'Angle', label: 'Ángulo', shortLabel: 'Ángulo', icon: 'angle' },
    {
      name: 'RectangleROI',
      label: 'ROI rectangular',
      shortLabel: 'ROI rect.',
      icon: 'rectangle'
    },
    { name: 'EllipticalROI', label: 'ROI elíptica', shortLabel: 'ROI', icon: 'roi' },
    { name: 'Probe', label: 'Valor de píxel', shortLabel: 'Sonda', icon: 'probe' },
    { name: 'ArrowAnnotate', label: 'Flecha / anotación', shortLabel: 'Anotar', icon: 'arrow' },
    { name: 'Eraser', label: 'Borrar una marca', shortLabel: 'Borrar', icon: 'eraser' }
  ];

  private readonly annotationEventHandler = (event: Event): void => {
    const detail = (event as CustomEvent<{ annotation?: cornerstoneTools.Types.Annotation }>).detail;
    const annotation = detail?.annotation;
    if (!this.annotationPerteneceAlVisor(annotation)) return;

    const toolName = this.valueToText(annotation?.metadata?.toolName);
    if (
      event.type === cornerstoneTools.Enums.Events.ANNOTATION_COMPLETED &&
      annotation &&
      this.editable &&
      ['Length', 'Angle', 'RectangleROI', 'EllipticalROI', 'Probe'].includes(toolName)
    ) {
      const currentText = this.valueToText(annotation.data.label);
      const imageIndex = this.getViewerImageIndex(annotation);
      this.openAnnotationDialog(
        toolName,
        currentText,
        Boolean(currentText),
        imageIndex >= 0 ? imageIndex : this.currentImageIndex,
        (text) => {
          annotation.data.label = text;
          this.sincronizarHallazgosDesdeCornerstone(true);
          this.renderCurrentViewport();
        },
        () => {
          annotation.data.label = '';
          this.sincronizarHallazgosDesdeCornerstone(true);
          this.renderCurrentViewport();
        }
      );
      return;
    }
    this.programarSincronizacionHallazgos();
  };

  private readonly stackNewImageHandler = (event: Event): void => {
    const detail = (event as CustomEvent<{ imageIdIndex?: number }>).detail;
    const index = Number(detail?.imageIdIndex);
    if (!Number.isInteger(index) || index < 0 || index >= this.viewerImages.length) return;
    this.currentImageIndex = index;
    this.actualizarMetadataDicom(index);
    this.cdr.detectChanges();
  };

  constructor(private readonly cdr: ChangeDetectorRef) {}

  ngAfterViewInit(): void {
    this.viewReady = true;
    this.abrirVisor();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['hallazgos']) {
      const signature = this.hallazgosSignature(this.hallazgos);
      if (signature === this.lastEmittedHallazgosSignature) {
        this.lastEmittedHallazgosSignature = null;
      } else {
        this.cargarHallazgosPersistidos(this.hallazgos);
      }
    }
    if (changes['estudio'] && this.viewReady && !changes['estudio'].firstChange) {
      this.abrirVisor();
    }
    if (changes['editable'] && this.viewReady) this.actualizarHerramientasPorPermiso();
  }

  ngOnDestroy(): void {
    this.viewerRequestId++;
    this.cerrarDialogoAnotacion(true);
    this.destroyViewer();
    this.releaseLocalFiles();
    if (this.annotationSyncTimer) clearTimeout(this.annotationSyncTimer);
  }

  get currentViewerImage(): ViewerImage | null {
    return this.viewerImages[this.currentImageIndex] ?? null;
  }

  get currentRadiografia(): VisorDicomRadiografia | null {
    return this.currentViewerImage?.radiografia ?? null;
  }

  get puedeIrAnterior(): boolean {
    return !this.isViewerLoading && this.currentImageIndex > 0;
  }

  get puedeIrSiguiente(): boolean {
    return !this.isViewerLoading && this.currentImageIndex < this.viewerImages.length - 1;
  }

  cerrarVisor(): void {
    this.sincronizarHallazgosDesdeCornerstone(false);
    this.viewerRequestId++;
    this.cerrarDialogoAnotacion(true);
    this.destroyViewer();
    this.releaseLocalFiles();
    this.cerrar.emit();
  }

  abrirSelectorArchivos(): void {
    if (!this.permitirAgregarArchivos || this.isViewerLoading) return;
    this.localFileInput?.nativeElement.click();
  }

  async seleccionarArchivosLocales(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    await this.agregarArchivosLocales(files);
  }

  onViewerDragOver(event: DragEvent): void {
    if (!this.permitirAgregarArchivos) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    this.isDraggingFiles = true;
  }

  onViewerDragLeave(event: DragEvent): void {
    if (!this.permitirAgregarArchivos) return;
    event.preventDefault();
    event.stopPropagation();
    const modal = this.dicomModal?.nativeElement;
    if (!modal || !(event.relatedTarget instanceof Node) || !modal.contains(event.relatedTarget)) {
      this.isDraggingFiles = false;
    }
  }

  async onViewerDrop(event: DragEvent): Promise<void> {
    if (!this.permitirAgregarArchivos) return;
    event.preventDefault();
    event.stopPropagation();
    this.isDraggingFiles = false;
    await this.agregarArchivosLocales(Array.from(event.dataTransfer?.files ?? []));
  }

  /**
   * Agrega una serie local al stack activo sin reiniciar el motor ni perder las marcas existentes.
   * Esta API permite que cualquier contenedor reutilice la carga local sin importar Cornerstone.
   */
  async agregarArchivosLocales(files: File[]): Promise<void> {
    if (!this.permitirAgregarArchivos || this.isViewerLoading || files.length === 0) return;
    const dicomFiles = files.filter((file) => this.esArchivoDicomLocal(file));
    if (dicomFiles.length === 0) {
      this.viewerWarning = 'Seleccione archivos DICOM válidos (.dcm).';
      this.cdr.detectChanges();
      return;
    }

    const previousImages = this.viewerImages;
    const addedImages = dicomFiles.map((file) => {
      const radiografia: VisorDicomRadiografia = {
        archivo: file,
        original_filename: file.name
      };
      return { imageId: this.registerLocalFile(file), radiografia };
    });
    const previousIndex = this.currentImageIndex;
    this.viewerImages = [...previousImages, ...addedImages];
    this.viewerWarning =
      dicomFiles.length < files.length
        ? 'Se omitieron archivos que no parecen ser DICOM.'
        : '';
    this.isViewerLoading = true;
    this.cdr.detectChanges();

    try {
      const viewport = this.getStackViewport();
      if (!viewport) throw new Error('El visor no está disponible para agregar archivos.');
      await viewport.setStack(this.viewerImages.map((image) => image.imageId), previousIndex);
      viewport.render();
      this.viewerStackInitialized = true;
      this.currentImageIndex = previousIndex;
      this.viewerError = '';
      this.actualizarMetadataDicom(previousIndex);
      this.archivosAgregados.emit([...dicomFiles]);
    } catch (error) {
      this.viewerImages = previousImages;
      for (const image of addedImages) this.releaseLocalFile(image.imageId);
      this.viewerWarning = this.errorMessage(
        error,
        'No se pudieron agregar los archivos DICOM al estudio actual.'
      );
    } finally {
      this.isViewerLoading = false;
      this.cdr.detectChanges();
      queueMicrotask(() => this.dicomViewport?.nativeElement.focus());
    }
  }

  emitirAccionInforme(): void {
    this.sincronizarHallazgosDesdeCornerstone(false);
    this.accionInforme.emit();
  }

  async anteriorImagen(): Promise<void> {
    if (this.puedeIrAnterior) await this.goToImage(this.currentImageIndex - 1);
  }

  async siguienteImagen(): Promise<void> {
    if (this.puedeIrSiguiente) await this.goToImage(this.currentImageIndex + 1);
  }

  async reintentarImagen(): Promise<void> {
    if (!this.currentViewerImage) return;
    if (!this.getStackViewport()) {
      this.abrirVisor();
      return;
    }
    await this.goToImage(this.currentImageIndex);
  }

  activarHerramienta(name: ViewerToolName): void {
    const toolGroup = cornerstoneTools.ToolGroupManager.getToolGroup(this.toolGroupId);
    if (!toolGroup || this.isViewerLoading || this.viewerError) return;
    if (this.esHerramientaDeHallazgo(name) && !this.editable) return;
    this.aplicarBindingsHerramientas(toolGroup, name);
    this.activeViewerTool = name;
    this.dicomViewport?.nativeElement.focus();
    this.cdr.detectChanges();
  }

  resetearVista(): void {
    const viewport = this.getStackViewport();
    if (!viewport) return;
    viewport.resetProperties();
    viewport.resetCamera();
    viewport.setViewPresentation({ rotation: 0, flipHorizontal: false, flipVertical: false });
    viewport.render();
    this.isInverted = false;
    this.isFlippedHorizontal = false;
    this.isFlippedVertical = false;
    this.viewerRotation = 0;
    this.cdr.detectChanges();
  }

  invertirImagen(): void {
    const viewport = this.getStackViewport();
    if (!viewport) return;
    const next = !Boolean(viewport.getProperties().invert);
    viewport.setProperties({ invert: next });
    viewport.render();
    this.isInverted = next;
    this.cdr.detectChanges();
  }

  rotarImagen(delta: -90 | 90): void {
    const viewport = this.getStackViewport();
    if (!viewport) return;
    const current = Number(viewport.getViewPresentation({ rotation: true }).rotation ?? 0);
    const next = (current + delta + 360) % 360;
    viewport.setViewPresentation({ rotation: next });
    viewport.render();
    this.viewerRotation = next;
    this.cdr.detectChanges();
  }

  voltearHorizontal(): void {
    const viewport = this.getStackViewport();
    if (!viewport) return;
    const next = !Boolean(viewport.getViewPresentation({ flipHorizontal: true }).flipHorizontal);
    viewport.setViewPresentation({ flipHorizontal: next });
    viewport.render();
    this.isFlippedHorizontal = next;
    this.cdr.detectChanges();
  }

  voltearVertical(): void {
    const viewport = this.getStackViewport();
    if (!viewport) return;
    const next = !Boolean(viewport.getViewPresentation({ flipVertical: true }).flipVertical);
    viewport.setViewPresentation({ flipVertical: next });
    viewport.render();
    this.isFlippedVertical = next;
    this.cdr.detectChanges();
  }

  alternarCine(): void {
    const element = this.dicomViewport?.nativeElement;
    if (!element || this.viewerImages.length < 2 || this.isViewerLoading || this.viewerError) return;
    if (this.isCinePlaying) {
      this.detenerCine();
    } else {
      cornerstoneTools.utilities.cine.playClip(element, { framesPerSecond: 8, loop: true });
      this.isCinePlaying = true;
    }
    this.cdr.detectChanges();
  }

  async alternarPantallaCompleta(): Promise<void> {
    const modal = this.dicomModal?.nativeElement;
    if (!modal) return;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await modal.requestFullscreen();
    } catch {
      this.viewerWarning = 'El navegador no permitió abrir el visor en pantalla completa.';
      this.cdr.detectChanges();
    }
  }

  eliminarHallazgo(hallazgo: HallazgoVisor): void {
    if (!this.editable) return;
    this.openConfirmDialog(
      'Eliminar hallazgo',
      'Esta acción quitará el hallazgo y su medición del informe. No se puede deshacer.',
      'Eliminar',
      () => this.ejecutarEliminarHallazgo(hallazgo)
    );
  }

  private ejecutarEliminarHallazgo(hallazgo: HallazgoVisor): void {
    if (hallazgo.persisted) {
      this.hallazgosVisor = this.hallazgosVisor.filter((item) => item !== hallazgo);
      this.emitirHallazgos();
      return;
    }
    cornerstoneTools.annotation.state.removeAnnotation(hallazgo.annotationUid);
    this.sincronizarHallazgosDesdeCornerstone(true);
    this.renderCurrentViewport();
  }

  borrarTodosLosHallazgos(): void {
    if (!this.editable) return;
    this.openConfirmDialog(
      'Borrar todos los hallazgos',
      `Se eliminarán las ${this.hallazgosVisor.length} mediciones y anotaciones de este estudio. No se puede deshacer.`,
      'Borrar todos',
      () => this.ejecutarBorrarTodosLosHallazgos()
    );
  }

  private ejecutarBorrarTodosLosHallazgos(): void {
    for (const hallazgo of this.hallazgosVisor) {
      if (!hallazgo.persisted) {
        cornerstoneTools.annotation.state.removeAnnotation(hallazgo.annotationUid);
      }
    }
    this.hallazgosVisor = [];
    this.emitirHallazgos();
    this.renderCurrentViewport();
  }

  private openConfirmDialog(
    title: string,
    message: string,
    confirmLabel: string,
    confirm: () => void
  ): void {
    this.confirmDialog = { title, message, confirmLabel, confirm };
    this.cdr.detectChanges();
    queueMicrotask(() => {
      this.confirmCancelButton?.nativeElement.focus();
    });
  }

  confirmarDialogoConfirmacion(): void {
    const dialog = this.confirmDialog;
    this.confirmDialog = null;
    this.cdr.detectChanges();
    dialog?.confirm();
    queueMicrotask(() => this.dicomViewport?.nativeElement.focus());
  }

  cancelarDialogoConfirmacion(): void {
    this.confirmDialog = null;
    this.cdr.detectChanges();
    queueMicrotask(() => this.dicomViewport?.nativeElement.focus());
  }

  private atraparFoco(event: KeyboardEvent, dialogSelector: string): void {
    const dialog = this.dicomModal?.nativeElement.querySelector<HTMLElement>(dialogSelector);
    if (!dialog) return;
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter((el) => el.offsetParent !== null);
    if (focusables.length === 0) return;

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;

    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    } else if (!dialog.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  anotarHallazgo(hallazgo: HallazgoVisor): void {
    if (!this.editable) return;
    const annotation = cornerstoneTools.annotation.state
      .getAllAnnotations()
      .find((item) => item.annotationUID === hallazgo.annotationUid);

    if (!annotation) {
      const previous = hallazgo.nota ?? '';
      this.openAnnotationDialog(
        this.toolNameFromHallazgo(hallazgo),
        previous,
        Boolean(previous),
        hallazgo.imageIndex,
        (text) => this.actualizarHallazgoPersistido(hallazgo, text),
        () => this.actualizarHallazgoPersistido(hallazgo, '')
      );
      return;
    }

    const currentText = this.valueToText(annotation.data.label);
    this.openAnnotationDialog(
      this.valueToText(annotation.metadata?.toolName),
      currentText,
      Boolean(currentText),
      hallazgo.imageIndex,
      (text) => {
        annotation.data.label = text;
        this.sincronizarHallazgosDesdeCornerstone(true);
        this.renderCurrentViewport();
      },
      () => {
        annotation.data.label = '';
        this.sincronizarHallazgosDesdeCornerstone(true);
        this.renderCurrentViewport();
      }
    );
  }

  guardarDialogoAnotacion(): void {
    const dialog = this.annotationDialog;
    const text = this.annotationDraft.trim();
    if (!dialog || !text) return;
    this.cerrarDialogoAnotacion(false);
    dialog.save(text);
  }

  cancelarDialogoAnotacion(): void {
    this.cerrarDialogoAnotacion(true);
  }

  quitarNotaDialogo(): void {
    const dialog = this.annotationDialog;
    if (!dialog || !dialog.canRemove) return;
    this.cerrarDialogoAnotacion(false);
    dialog.remove();
  }

  esHerramientaDeHallazgo(name: ViewerToolName): boolean {
    return [
      'Length',
      'Angle',
      'RectangleROI',
      'EllipticalROI',
      'Probe',
      'ArrowAnnotate',
      'Eraser'
    ].includes(name);
  }

  getHistoria(): string {
    return (
      this.valueToText(
        this.estudio?.historia_clinica ?? this.estudio?.historia ?? this.estudio?.['paciente_id']
      ) || 'Sin registro'
    );
  }

  getNombreDicom(): string {
    return (
      this.getRadiografiaValue(['dicom_patient_name', 'patient_name']) ||
      this.valueToText(this.estudio?.paciente) ||
      'Paciente sin identificar'
    ).replace(/\^/g, ' ');
  }

  getIdDicom(): string {
    return (
      this.getRadiografiaValue(['dicom_patient_id', 'patient_id']) ||
      this.getHistoria() ||
      'No disponible'
    );
  }

  getFechaDicom(): string {
    const value =
      this.getRadiografiaValue(['dicom_study_date', 'study_date']) ||
      this.valueToText(this.estudio?.fecha_estudio);
    if (/^\d{8}$/.test(value)) {
      return `${value.slice(6, 8)}/${value.slice(4, 6)}/${value.slice(0, 4)}`;
    }
    if (/^\d{4}-\d{2}-\d{2}/.test(value)) {
      const [year, month, day] = value.slice(0, 10).split('-');
      return `${day}/${month}/${year}`;
    }
    return value || 'No disponible';
  }

  getModalidadDicom(): string {
    return (
      this.getRadiografiaValue(['modality', 'modalidad']) ||
      this.valueToText(this.estudio?.tipo_estudio) ||
      'No disponible'
    );
  }

  getNombreArchivoDicom(): string {
    return (
      this.getRadiografiaValue(['original_filename', 'nombre_archivo', 'ruta_archivo']) ||
      'Imagen DICOM'
    );
  }

  getProyeccionDicom(): string {
    return (
      this.getRadiografiaValue(['proyeccion', 'view_position']) ||
      this.valueToText(this.estudio?.proyeccion) ||
      'No disponible'
    );
  }

  @HostListener('document:keydown', ['$event'])
  handleKeyboard(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;

    if (this.confirmDialog) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.cancelarDialogoConfirmacion();
      } else if (event.key === 'Tab') {
        this.atraparFoco(event, '.confirm-dialog');
      }
      return;
    }

    if (this.annotationDialog) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.cancelarDialogoAnotacion();
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        event.stopPropagation();
        this.guardarDialogoAnotacion();
      } else if (event.key === 'Tab') {
        this.atraparFoco(event, '.annotation-dialog');
      }
      return;
    }

    if (this.isTextEditingTarget(event.target)) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      const element = this.dicomViewport?.nativeElement;
      if (element) {
        try {
          const annotationUid = cornerstoneTools.cancelActiveManipulations(element);
          if (annotationUid) {
            cornerstoneTools.store.state.isInteractingWithTool = false;
            cornerstoneTools.store.state.isMultiPartToolActive = false;
            this.activarHerramienta('Pan');
            return;
          }
        } catch {
          // El viewport puede no haber terminado de inicializar sus herramientas.
        }
      }
      this.cerrarVisor();
      return;
    }

    if (!this.viewportTieneFoco()) return;

    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      void this.anteriorImagen();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      void this.siguienteImagen();
    } else if (event.key.toLowerCase() === 'r' && !event.repeat) {
      event.preventDefault();
      this.resetearVista();
    } else if (event.key.toLowerCase() === 'i' && !event.repeat) {
      event.preventDefault();
      this.invertirImagen();
    } else if (event.code === 'Space' && !event.repeat) {
      event.preventDefault();
      this.alternarCine();
    }
  }

  @HostListener('window:resize')
  resizeViewer(): void {
    cornerstone.getRenderingEngine(this.renderingEngineId)?.resize(true, false);
  }

  @HostListener('document:fullscreenchange')
  fullscreenChanged(): void {
    this.isFullscreen = document.fullscreenElement === this.dicomModal?.nativeElement;
    this.resizeViewer();
    this.cdr.detectChanges();
  }

  private abrirVisor(): void {
    this.viewerRequestId++;
    this.cerrarDialogoAnotacion(true);
    this.destroyViewer();
    this.releaseLocalFiles();
    const radiografias = this.getRadiografias();
    this.viewerImages = radiografias
      .map((radiografia) => {
        const imageId = this.buildViewerImageId(radiografia);
        return imageId ? { imageId, radiografia } : null;
      })
      .filter((image): image is ViewerImage => image !== null);
    this.currentImageIndex = 0;
    this.viewerError = '';
    this.viewerWarning = '';
    this.imageErrors = {};
    this.activeViewerTool = 'Pan';
    this.viewerStackInitialized = false;
    this.isCinePlaying = false;
    this.isInverted = false;
    this.isFlippedHorizontal = false;
    this.isFlippedVertical = false;
    this.viewerRotation = 0;
    this.cargarHallazgosPersistidos(this.hallazgos);

    if (this.viewerImages.length === 0) {
      this.isViewerLoading = false;
      this.viewerError = radiografias.length
        ? 'Las imágenes de este estudio no tienen una URL DICOM válida.'
        : 'Este estudio todavía no tiene imágenes DICOM disponibles.';
      this.cdr.detectChanges();
      return;
    }

    this.isViewerLoading = true;
    const requestId = this.viewerRequestId;
    this.cdr.detectChanges();
    requestAnimationFrame(() => void this.initializeViewer(requestId));
  }

  private async initializeViewer(requestId: number): Promise<void> {
    try {
      await this.ensureCornerstoneInitialized();
      if (requestId !== this.viewerRequestId) return;
      const element = this.dicomViewport?.nativeElement;
      if (!element) throw new Error('No se pudo preparar el área de visualización.');

      this.destroyViewer();
      const renderingEngine = new cornerstone.RenderingEngine(this.renderingEngineId);
      renderingEngine.enableElement({
        viewportId: this.viewportId,
        type: cornerstone.Enums.ViewportType.STACK,
        element,
        defaultOptions: { background: [0, 0, 0] as cornerstone.Types.Point3 }
      });
      this.prepararInteraccionVisor(element);
      await this.goToImage(0, requestId);
      if (this.viewerError || requestId !== this.viewerRequestId) return;
      this.configureViewerTools();
      this.listenForAnnotationChanges();
      this.validarInteraccionVisor(element);
      this.sincronizarHallazgosDesdeCornerstone(false);
      element.focus();
      requestAnimationFrame(() => this.resizeViewer());
    } catch (error) {
      if (requestId !== this.viewerRequestId) return;
      this.isViewerLoading = false;
      this.viewerError = this.errorMessage(
        error,
        'No se pudo inicializar el visor DICOM. Verifique el archivo y vuelva a intentar.'
      );
      this.cdr.detectChanges();
    }
  }

  private async goToImage(index: number, requestId = this.viewerRequestId): Promise<void> {
    if (index < 0 || index >= this.viewerImages.length || requestId !== this.viewerRequestId) return;
    const viewport = this.getStackViewport();
    if (!viewport) {
      this.viewerError = 'El visor no está disponible. Cierre la ventana y vuelva a abrir el estudio.';
      this.isViewerLoading = false;
      this.cdr.detectChanges();
      return;
    }

    this.currentImageIndex = index;
    this.isViewerLoading = true;
    this.viewerError = '';
    this.cdr.detectChanges();
    try {
      if (!this.viewerStackInitialized) {
        await viewport.setStack(this.viewerImages.map((image) => image.imageId), index);
        this.viewerStackInitialized = true;
      } else {
        await viewport.setImageIdIndex(index);
      }
      if (requestId !== this.viewerRequestId) return;
      viewport.render();
      this.actualizarMetadataDicom(index);
      delete this.imageErrors[index];
      this.isViewerLoading = false;
      this.cdr.detectChanges();
    } catch (error) {
      if (requestId !== this.viewerRequestId) return;
      const message = this.errorMessage(
        error,
        `No se pudo cargar la imagen DICOM ${index + 1}. Puede reintentar o continuar con otra imagen.`
      );
      this.imageErrors[index] = message;
      this.viewerError = message;
      this.isViewerLoading = false;
      this.cdr.detectChanges();
    }
  }

  private ensureCornerstoneInitialized(): Promise<void> {
    if (!Visor.cornerstoneInitialization) {
      Visor.cornerstoneInitialization = (async () => {
        await cornerstone.init();
        dicomImageLoaderInternal.setOptions({ strict: false });
        dicomUriLoader.register();
        dicomWebLoader.register();
        const maxWebWorkers = navigator.hardwareConcurrency
          ? Math.min(navigator.hardwareConcurrency, 7)
          : 1;
        cornerstone.getWebWorkerManager().registerWorker(
          'dicomImageLoader',
          () =>
            new Worker(new URL('./dicom-image-loader.worker', import.meta.url), {
              type: 'module'
            }),
          { maxWorkerInstances: maxWebWorkers, overwrite: true }
        );
        cornerstoneTools.init();

        if (!Visor.toolsRegistered) {
          for (const tool of [
            cornerstoneTools.WindowLevelTool,
            cornerstoneTools.PanTool,
            cornerstoneTools.ZoomTool,
            cornerstoneTools.LengthTool,
            cornerstoneTools.AngleTool,
            cornerstoneTools.RectangleROITool,
            cornerstoneTools.EllipticalROITool,
            cornerstoneTools.ProbeTool,
            cornerstoneTools.ArrowAnnotateTool,
            cornerstoneTools.EraserTool,
            cornerstoneTools.StackScrollTool
          ]) {
            try {
              cornerstoneTools.addTool(tool);
            } catch {
              // Las herramientas de Cornerstone son globales y otro visor pudo registrarlas.
            }
          }
          Visor.toolsRegistered = true;
        }
      })().catch((error: unknown) => {
        Visor.cornerstoneInitialization = null;
        throw error;
      });
    }
    return Visor.cornerstoneInitialization;
  }

  private destroyViewer(): void {
    this.stopListeningForAnnotationChanges();
    this.detenerCine();
    const element = this.dicomViewport?.nativeElement;
    if (element) {
      try {
        cornerstoneTools.cancelActiveManipulations(element);
      } catch {
        // El visor puede estar parcialmente destruido al cambiar de pantalla.
      }
      element.removeEventListener('contextmenu', this.preventViewportContextMenu);
      element.removeEventListener('mousedown', this.focusViewportOnMouseDown);
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    cornerstoneTools.store.state.isInteractingWithTool = false;
    cornerstoneTools.store.state.isMultiPartToolActive = false;
    if (cornerstoneTools.ToolGroupManager.getToolGroup(this.toolGroupId)) {
      cornerstoneTools.ToolGroupManager.destroyToolGroup(this.toolGroupId);
    }
    cornerstone.getRenderingEngine(this.renderingEngineId)?.destroy();
  }

  private configureViewerTools(): void {
    if (cornerstoneTools.ToolGroupManager.getToolGroup(this.toolGroupId)) {
      cornerstoneTools.ToolGroupManager.destroyToolGroup(this.toolGroupId);
    }
    const toolGroup = cornerstoneTools.ToolGroupManager.createToolGroup(this.toolGroupId);
    if (!toolGroup) throw new Error('No se pudo crear el grupo de herramientas del visor.');

    for (const tool of this.viewerTools) {
      let configuration: cornerstoneTools.Types.ToolConfiguration | undefined;
      if (tool.name === 'ArrowAnnotate') {
        configuration = {
          getTextCallback: (done: (text: string) => void) => {
            this.openAnnotationDialog(
              'ArrowAnnotate',
              '',
              false,
              null,
              done,
              undefined,
              () => done('')
            );
          },
          changeTextCallback: (
            data: unknown,
            _eventData: unknown,
            done: (text: string) => void
          ) => {
            const previous = this.isRecord(data) ? this.valueToText(data['label']) : '';
            this.openAnnotationDialog(
              'ArrowAnnotate',
              previous,
              Boolean(previous),
              null,
              done,
              () => done(''),
              () => done(previous)
            );
          }
        };
      } else if (['Length', 'Angle', 'RectangleROI', 'EllipticalROI', 'Probe'].includes(tool.name)) {
        configuration = {
          getTextLines: (data: unknown, targetId: string) =>
            this.getMeasurementTextLines(tool.name, data, targetId)
        };
      }
      toolGroup.addTool(tool.name, configuration);
      toolGroup.setToolPassive(tool.name);
    }
    toolGroup.addTool(cornerstoneTools.StackScrollTool.toolName);
    toolGroup.addViewport(this.viewportId, this.renderingEngineId);
    this.activeViewerTool = 'Pan';
    this.aplicarBindingsHerramientas(toolGroup, this.activeViewerTool);
  }

  private aplicarBindingsHerramientas(
    toolGroup: cornerstoneTools.Types.IToolGroup,
    primaryTool: ViewerToolName
  ): void {
    for (const tool of this.viewerTools) {
      if (!toolGroup.hasTool(tool.name)) continue;
      if (this.esHerramientaDeHallazgo(tool.name) && !this.editable) {
        toolGroup.setToolEnabled(tool.name);
      } else {
        toolGroup.setToolPassive(tool.name, { removeAllBindings: true });
      }
    }
    toolGroup.setToolPassive(cornerstoneTools.StackScrollTool.toolName, {
      removeAllBindings: true
    });
    toolGroup.setToolActive(primaryTool, {
      bindings: [
        { mouseButton: cornerstoneTools.Enums.MouseBindings.Primary },
        { numTouchPoints: 1 }
      ]
    });
    toolGroup.setToolActive(cornerstoneTools.PanTool.toolName, {
      bindings: [{ mouseButton: cornerstoneTools.Enums.MouseBindings.Auxiliary }]
    });
    toolGroup.setToolActive(cornerstoneTools.ZoomTool.toolName, {
      bindings: [
        { mouseButton: cornerstoneTools.Enums.MouseBindings.Secondary },
        { mouseButton: cornerstoneTools.Enums.MouseBindings.Wheel },
        { numTouchPoints: 2 }
      ]
    });
  }

  private actualizarHerramientasPorPermiso(): void {
    const toolGroup = cornerstoneTools.ToolGroupManager.getToolGroup(this.toolGroupId);
    if (!toolGroup) return;
    const nextTool = !this.editable && this.esHerramientaDeHallazgo(this.activeViewerTool)
      ? 'Pan'
      : this.activeViewerTool;
    this.aplicarBindingsHerramientas(toolGroup, nextTool);
    this.activeViewerTool = nextTool;
    this.cdr.detectChanges();
  }

  private prepararInteraccionVisor(element: HTMLDivElement): void {
    element.addEventListener('contextmenu', this.preventViewportContextMenu);
    element.addEventListener('mousedown', this.focusViewportOnMouseDown);
    element.style.touchAction = 'none';
    element.style.userSelect = 'none';
    if (!cornerstoneTools.store.state.enabledElements.includes(element)) {
      cornerstoneTools.store.addEnabledElement(
        new CustomEvent(cornerstone.Enums.Events.ELEMENT_ENABLED, {
          detail: {
            element,
            viewportId: this.viewportId,
            renderingEngineId: this.renderingEngineId
          }
        })
      );
    }
    this.resizeObserver?.disconnect();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => requestAnimationFrame(() => this.resizeViewer()));
      this.resizeObserver.observe(element);
    }
  }

  private validarInteraccionVisor(element: HTMLDivElement): void {
    const toolGroup = cornerstoneTools.ToolGroupManager.getToolGroupForViewport(
      this.viewportId,
      this.renderingEngineId
    );
    const svgLayer = element.querySelector(`#svg-layer-${this.viewportId}`);
    const activeOptions = toolGroup?.getToolOptions(this.activeViewerTool);
    if (toolGroup?.id !== this.toolGroupId || !svgLayer || !activeOptions?.bindings?.length) {
      throw new Error('La imagen se cargó, pero no fue posible activar sus herramientas interactivas.');
    }
  }

  private detenerCine(): void {
    const element = this.dicomViewport?.nativeElement;
    if (element) {
      try {
        cornerstoneTools.utilities.cine.stopClip(element);
      } catch {
        // No hay clip activo o el viewport ya fue liberado.
      }
    }
    this.isCinePlaying = false;
  }

  private getStackViewport(): cornerstone.Types.IStackViewport | null {
    return (
      (cornerstone
        .getRenderingEngine(this.renderingEngineId)
        ?.getViewport(this.viewportId) as cornerstone.Types.IStackViewport | undefined) ?? null
    );
  }

  private listenForAnnotationChanges(): void {
    this.stopListeningForAnnotationChanges();
    const events = cornerstoneTools.Enums.Events;
    cornerstone.eventTarget.addEventListener(
      events.ANNOTATION_COMPLETED,
      this.annotationEventHandler as EventListener
    );
    cornerstone.eventTarget.addEventListener(
      events.ANNOTATION_MODIFIED,
      this.annotationEventHandler as EventListener
    );
    cornerstone.eventTarget.addEventListener(
      events.ANNOTATION_REMOVED,
      this.annotationEventHandler as EventListener
    );
    this.dicomViewport?.nativeElement.addEventListener(
      cornerstone.Enums.Events.STACK_NEW_IMAGE,
      this.stackNewImageHandler as EventListener
    );
  }

  private stopListeningForAnnotationChanges(): void {
    const events = cornerstoneTools.Enums.Events;
    cornerstone.eventTarget.removeEventListener(
      events.ANNOTATION_COMPLETED,
      this.annotationEventHandler as EventListener
    );
    cornerstone.eventTarget.removeEventListener(
      events.ANNOTATION_MODIFIED,
      this.annotationEventHandler as EventListener
    );
    cornerstone.eventTarget.removeEventListener(
      events.ANNOTATION_REMOVED,
      this.annotationEventHandler as EventListener
    );
    this.dicomViewport?.nativeElement.removeEventListener(
      cornerstone.Enums.Events.STACK_NEW_IMAGE,
      this.stackNewImageHandler as EventListener
    );
  }

  private openAnnotationDialog(
    toolName: string,
    currentText: string,
    editing: boolean,
    imageIndex: number | null,
    save: (text: string) => void,
    remove?: () => void,
    cancel?: () => void
  ): void {
    if (this.annotationDialog) this.cerrarDialogoAnotacion(true);
    const toolLabels: Record<string, string> = {
      Length: 'Medición de longitud',
      Angle: 'Medición de ángulo',
      RectangleROI: 'ROI rectangular',
      EllipticalROI: 'ROI elíptica',
      Probe: 'Valor de píxel',
      ArrowAnnotate: 'Anotación libre'
    };
    this.annotationDraft = currentText;
    this.annotationDialog = {
      title: editing ? 'Editar hallazgo clínico' : 'Registrar hallazgo clínico',
      toolLabel: toolLabels[toolName] ?? 'Hallazgo DICOM',
      imageNumber: (imageIndex ?? this.currentImageIndex) + 1,
      editing,
      canRemove: editing,
      save,
      remove: remove ?? (() => save('')),
      cancel: cancel ?? (() => undefined)
    };
    this.cdr.detectChanges();
    queueMicrotask(() => {
      this.annotationTextarea?.nativeElement.focus();
      this.annotationTextarea?.nativeElement.select();
    });
  }

  private cerrarDialogoAnotacion(invokeCancel: boolean): void {
    const dialog = this.annotationDialog;
    this.annotationDialog = null;
    this.annotationDraft = '';
    this.cdr.detectChanges();
    if (invokeCancel) dialog?.cancel();
    if (!invokeCancel) queueMicrotask(() => this.dicomViewport?.nativeElement.focus());
  }

  private programarSincronizacionHallazgos(): void {
    if (this.annotationSyncTimer) clearTimeout(this.annotationSyncTimer);
    this.annotationSyncTimer = setTimeout(() => {
      this.annotationSyncTimer = null;
      this.sincronizarHallazgosDesdeCornerstone(true);
    }, 120);
  }

  private sincronizarHallazgosDesdeCornerstone(forceEmpty: boolean): void {
    if (this.viewerImages.length === 0) return;
    const hallazgos = cornerstoneTools.annotation.state
      .getAllAnnotations()
      .filter((annotation) => this.annotationPerteneceAlVisor(annotation))
      .map((annotation) => this.annotationToHallazgo(annotation))
      .filter((hallazgo): hallazgo is HallazgoVisor => hallazgo !== null)
      .sort((a, b) => a.imageIndex - b.imageIndex || a.annotationUid.localeCompare(b.annotationUid));

    const merged = this.mergeCornerstoneHallazgos(hallazgos);
    if (merged.length === 0 && !forceEmpty) return;
    this.hallazgosVisor = merged;
    this.emitirHallazgos();
    this.cdr.detectChanges();
  }

  private emitirHallazgos(): void {
    const payload = this.hallazgosVisor.map((hallazgo) => ({
      tipo: hallazgo.tipo,
      texto: hallazgo.texto,
      ...(hallazgo.nota ? { nota: hallazgo.nota } : {}),
      radiografia_id: hallazgo.radiografia_id,
      coordenadas: hallazgo.coordenadas.map((point) => [...point]),
      medicion: { ...hallazgo.medicion }
    }));
    this.lastEmittedHallazgosSignature = this.hallazgosSignature(payload);
    this.hallazgosChange.emit(payload);
  }

  private mergeCornerstoneHallazgos(dynamicHallazgos: HallazgoVisor[]): HallazgoVisor[] {
    const dynamicKeys = new Set(
      dynamicHallazgos.map((hallazgo) => this.hallazgoIdentity(hallazgo))
    );
    const persisted = this.hallazgosVisor.filter(
      (hallazgo) => hallazgo.persisted && !dynamicKeys.has(this.hallazgoIdentity(hallazgo))
    );
    return [...persisted, ...dynamicHallazgos].sort(
      (a, b) => a.imageIndex - b.imageIndex || a.annotationUid.localeCompare(b.annotationUid)
    );
  }

  private cargarHallazgosPersistidos(hallazgos: HallazgoDicom[] | null | undefined): void {
    if (!Array.isArray(hallazgos)) {
      this.hallazgosVisor = [];
      return;
    }
    const radiografias = this.getRadiografias();
    this.hallazgosVisor = hallazgos.map((hallazgo, index) => {
      const radiografiaId = Number(hallazgo.radiografia_id);
      const imageIndex = radiografias.findIndex(
        (radiografia) =>
          Number.isFinite(radiografiaId) && Number(radiografia.radiografia_id) === radiografiaId
      );
      return {
        tipo: this.isHallazgoTipo(hallazgo.tipo) ? hallazgo.tipo : 'anotacion',
        texto: this.valueToText(hallazgo.texto) || 'Hallazgo registrado',
        ...(this.valueToText(hallazgo.nota) ? { nota: this.valueToText(hallazgo.nota) } : {}),
        radiografia_id: Number.isInteger(radiografiaId) && radiografiaId > 0 ? radiografiaId : null,
        coordenadas: Array.isArray(hallazgo.coordenadas)
          ? hallazgo.coordenadas
              .filter((point): point is number[] => Array.isArray(point))
              .map((point) => point.map((coordinate) => Number(coordinate)))
          : [],
        medicion: this.isRecord(hallazgo.medicion)
          ? Object.fromEntries(
              Object.entries(hallazgo.medicion).filter(
                (entry): entry is [string, number | string] =>
                  typeof entry[1] === 'number' || typeof entry[1] === 'string'
              )
            )
          : {},
        annotationUid: `persisted-${this.estudio?.estudio_id ?? 'study'}-${index}`,
        imageIndex: imageIndex >= 0 ? imageIndex : 0,
        persisted: true
      };
    });
  }

  private annotationPerteneceAlVisor(annotation?: cornerstoneTools.Types.Annotation): boolean {
    if (!annotation || !annotation.annotationUID) return false;
    const toolName = this.valueToText(annotation.metadata?.toolName);
    if (
      !['Length', 'Angle', 'RectangleROI', 'EllipticalROI', 'Probe', 'ArrowAnnotate'].includes(
        toolName
      )
    ) {
      return false;
    }
    return this.getViewerImageIndex(annotation) >= 0;
  }

  private getViewerImageIndex(annotation: cornerstoneTools.Types.Annotation): number {
    const referencedImageId = this.valueToText(annotation.metadata?.referencedImageId);
    if (!referencedImageId) return this.viewerImages.length === 1 ? 0 : -1;
    const normalizedReference = this.normalizeDicomImageId(referencedImageId);
    return this.viewerImages.findIndex(
      (image) => this.normalizeDicomImageId(image.imageId) === normalizedReference
    );
  }

  private normalizeDicomImageId(imageId: string): string {
    return imageId.replace(/^(?:wadouri|wado-uri):/i, '').trim();
  }

  private annotationToHallazgo(
    annotation: cornerstoneTools.Types.Annotation
  ): HallazgoVisor | null {
    const annotationUid = this.valueToText(annotation.annotationUID);
    const toolName = this.valueToText(annotation.metadata?.toolName);
    const imageIndex = this.getViewerImageIndex(annotation);
    if (!annotationUid || imageIndex < 0) return null;

    const radiografia = this.viewerImages[imageIndex]?.radiografia;
    const radiografiaId = Number(radiografia?.radiografia_id);
    const points = annotation.data.handles?.points ?? [];
    const coordenadas = points.map((point) =>
      Array.from(point, (coordinate) => this.roundNumber(Number(coordinate), 4))
    );
    const stats = this.getAnnotationStats(annotation);
    const prefix = `Imagen ${imageIndex + 1}`;
    const nota = this.valueToText(annotation.data.label);
    const textoNota = nota ? `. Nota clínica: ${nota}` : '';
    const common = {
      annotationUid,
      imageIndex,
      radiografia_id: Number.isFinite(radiografiaId) ? radiografiaId : null,
      coordenadas
    };

    if (toolName === 'Length') {
      const value = this.numberValue(stats['length']);
      const unit = this.valueToText(stats['unit']) || 'mm';
      return {
        ...common,
        tipo: 'longitud',
        texto: `${prefix}: longitud ${
          value === null ? 'pendiente de cálculo' : `${this.formatNumber(value)} ${unit}`
        }${textoNota}`,
        ...(nota ? { nota } : {}),
        medicion: value === null ? {} : { valor: value, unidad: unit }
      };
    }

    if (toolName === 'Angle') {
      const value = this.numberValue(stats['angle']);
      return {
        ...common,
        tipo: 'angulo',
        texto: `${prefix}: ángulo ${
          value === null ? 'pendiente de cálculo' : `${this.formatNumber(value)}°`
        }${textoNota}`,
        ...(nota ? { nota } : {}),
        medicion: value === null ? {} : { valor: value, unidad: 'grados' }
      };
    }

    if (toolName === 'RectangleROI' || toolName === 'EllipticalROI') {
      const area = this.numberValue(stats['area']);
      const mean = this.numberValue(stats['mean']);
      const max = this.numberValue(stats['max']);
      const stdDev = this.numberValue(stats['stdDev']);
      const areaUnit = this.valueToText(stats['areaUnit']) || 'mm²';
      const rectangular = toolName === 'RectangleROI';
      const parts = [
        area === null ? '' : `área ${this.formatNumber(area)} ${areaUnit}`,
        mean === null ? '' : `media ${this.formatNumber(mean)}`,
        max === null ? '' : `máx. ${this.formatNumber(max)}`,
        stdDev === null ? '' : `DE ${this.formatNumber(stdDev)}`
      ].filter(Boolean);
      const medicion: Record<string, number | string> = {};
      if (area !== null) {
        medicion['area'] = area;
        medicion['unidad_area'] = areaUnit;
      }
      if (mean !== null) medicion['media'] = mean;
      if (max !== null) medicion['maximo'] = max;
      if (stdDev !== null) medicion['desviacion_estandar'] = stdDev;
      return {
        ...common,
        tipo: rectangular ? 'roi_rectangular' : 'roi_eliptica',
        texto: `${prefix}: ROI ${rectangular ? 'rectangular' : 'elíptica'}${
          parts.length ? ` (${parts.join(', ')})` : ''
        }${textoNota}`,
        ...(nota ? { nota } : {}),
        medicion
      };
    }

    if (toolName === 'Probe') {
      const rawValue = stats['value'];
      const value = this.numberValue(rawValue);
      const rawUnit = stats['modalityUnit'];
      const unit = Array.isArray(rawUnit)
        ? rawUnit.map((item) => this.valueToText(item)).filter(Boolean).join(' / ')
        : this.valueToText(rawUnit);
      const valueText = Array.isArray(rawValue)
        ? rawValue.map((item) => this.valueToText(item)).filter(Boolean).join(' / ')
        : this.valueToText(rawValue);
      const medicion: Record<string, number | string> = {};
      if (value !== null) medicion['valor'] = value;
      else if (valueText) medicion['valor'] = valueText;
      if (unit) medicion['unidad'] = unit;
      return {
        ...common,
        tipo: 'valor_pixel',
        texto: `${prefix}: valor de píxel ${valueText || 'pendiente de cálculo'}${
          unit ? ` ${unit}` : ''
        }${textoNota}`,
        ...(nota ? { nota } : {}),
        medicion
      };
    }

    if (toolName === 'ArrowAnnotate') {
      const label = nota || 'Hallazgo señalado';
      return {
        ...common,
        tipo: 'anotacion',
        texto: `${prefix}: ${label}`,
        nota: label,
        medicion: { etiqueta: label }
      };
    }
    return null;
  }

  private getAnnotationStats(annotation: cornerstoneTools.Types.Annotation): UnknownRecord {
    const cachedStats = annotation.data.cachedStats;
    if (!this.isRecord(cachedStats)) return {};
    return (
      Object.values(cachedStats)
        .filter((value): value is UnknownRecord => this.isRecord(value))
        .find((stats) =>
          ['length', 'angle', 'area', 'mean', 'max', 'stdDev', 'value'].some(
            (key) => stats[key] !== null && stats[key] !== undefined
          )
        ) ?? {}
    );
  }

  private getMeasurementTextLines(toolName: string, data: unknown, targetId: string): string[] {
    if (!this.isRecord(data)) return [];
    const lines: string[] = [];
    const nota = this.valueToText(data['label']);
    if (nota) lines.push(`Nota: ${nota}`);
    const cachedStats = this.isRecord(data['cachedStats']) ? data['cachedStats'] : null;
    if (!cachedStats) return lines;
    const targetStats = this.isRecord(cachedStats[targetId])
      ? cachedStats[targetId]
      : Object.values(cachedStats).find((value): value is UnknownRecord => this.isRecord(value));
    if (!targetStats) return lines;

    const numericValue = (value: unknown): number | null => {
      if (value === null || value === undefined || value === '') return null;
      const numeric = Number(value);
      return Number.isFinite(numeric) ? numeric : null;
    };
    const fixed = (value: number): string => value.toFixed(1);

    if (toolName === 'Length') {
      const length = numericValue(targetStats['length']);
      if (length !== null) {
        lines.push(`${fixed(length)} ${this.valueToText(targetStats['unit']) || 'mm'}`);
      }
      return lines;
    }
    if (toolName === 'Angle') {
      const angle = numericValue(targetStats['angle']);
      if (angle !== null) lines.push(`${fixed(angle)}°`);
      return lines;
    }
    if (toolName === 'RectangleROI' || toolName === 'EllipticalROI') {
      const area = numericValue(targetStats['area']);
      const mean = numericValue(targetStats['mean']);
      const max = numericValue(targetStats['max']);
      const stdDev = numericValue(targetStats['stdDev']);
      if (area !== null) {
        lines.push(`Área: ${fixed(area)} ${this.valueToText(targetStats['areaUnit']) || 'mm²'}`);
      }
      if (mean !== null) lines.push(`Media: ${fixed(mean)}`);
      if (max !== null) lines.push(`Máx.: ${fixed(max)}`);
      if (stdDev !== null) lines.push(`DE: ${fixed(stdDev)}`);
      return lines;
    }
    if (toolName === 'Probe') {
      const values = Array.isArray(targetStats['value'])
        ? targetStats['value']
        : [targetStats['value']];
      const units = Array.isArray(targetStats['modalityUnit'])
        ? targetStats['modalityUnit']
        : [targetStats['modalityUnit']];
      values.forEach((value, index) => {
        const numeric = numericValue(value);
        const valueText = numeric === null ? this.valueToText(value) : fixed(numeric);
        const unit = this.valueToText(units[index] ?? units[0]);
        if (valueText) lines.push(`${valueText}${unit ? ` ${unit}` : ''}`);
      });
    }
    return lines;
  }

  private actualizarHallazgoPersistido(hallazgo: HallazgoVisor, text: string): void {
    const note = text.trim();
    const baseText = hallazgo.texto.split('. Nota clínica:')[0];
    hallazgo.nota = note || undefined;
    if (hallazgo.tipo === 'anotacion') {
      hallazgo.texto = `Imagen ${hallazgo.imageIndex + 1}: ${note || 'Hallazgo señalado'}`;
      hallazgo.medicion = note ? { ...hallazgo.medicion, etiqueta: note } : {};
    } else {
      hallazgo.texto = note ? `${baseText}. Nota clínica: ${note}` : baseText;
    }
    this.hallazgosVisor = [...this.hallazgosVisor];
    this.emitirHallazgos();
    this.cdr.detectChanges();
  }

  private toolNameFromHallazgo(hallazgo: HallazgoDicom): string {
    const names: Record<HallazgoDicomTipo, string> = {
      longitud: 'Length',
      angulo: 'Angle',
      roi_rectangular: 'RectangleROI',
      roi_eliptica: 'EllipticalROI',
      valor_pixel: 'Probe',
      anotacion: 'ArrowAnnotate'
    };
    return names[hallazgo.tipo];
  }

  private hallazgoIdentity(hallazgo: HallazgoDicom): string {
    return JSON.stringify({
      tipo: hallazgo.tipo,
      radiografia_id: hallazgo.radiografia_id,
      coordenadas: hallazgo.coordenadas,
      medicion: hallazgo.medicion,
      nota: hallazgo.nota ?? '',
      texto: hallazgo.texto
    });
  }

  private hallazgosSignature(hallazgos: HallazgoDicom[] | null | undefined): string {
    return JSON.stringify(
      Array.isArray(hallazgos)
        ? hallazgos.map((hallazgo) => ({
            tipo: hallazgo.tipo,
            texto: hallazgo.texto,
            nota: hallazgo.nota ?? '',
            radiografia_id: hallazgo.radiografia_id,
            coordenadas: hallazgo.coordenadas,
            medicion: hallazgo.medicion
          }))
        : []
    );
  }

  private renderCurrentViewport(): void {
    cornerstone.getRenderingEngine(this.renderingEngineId)?.getViewport(this.viewportId)?.render();
  }

  private viewportTieneFoco(): boolean {
    const viewport = this.dicomViewport?.nativeElement;
    const activeElement = document.activeElement;
    return Boolean(viewport && activeElement && (activeElement === viewport || viewport.contains(activeElement)));
  }

  private isTextEditingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    if (target instanceof HTMLElement) {
      const tagName = target.tagName.toLowerCase();
      if (
        ['input', 'textarea', 'select'].includes(tagName) ||
        target.isContentEditable ||
        target.contentEditable === 'true' ||
        target.getAttribute('role') === 'textbox' ||
        target.role === 'textbox'
      ) {
        return true;
      }
    }
    return Boolean(
      target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')
    );
  }

  private numberValue(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null;
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : null;
  }

  private roundNumber(value: number, decimals: number): number {
    if (!Number.isFinite(value)) return 0;
    const factor = 10 ** decimals;
    return Math.round(value * factor) / factor;
  }

  private formatNumber(value: number): string {
    return new Intl.NumberFormat('es-BO', { maximumFractionDigits: 2 }).format(value);
  }

  private buildImageId(rawUrl: unknown): string {
    const value = this.valueToText(rawUrl);
    if (!value) return '';
    if (/^(?:wadouri|wado-uri):/i.test(value)) return value;
    try {
      const apiOrigin = new URL(this.apiUrl).origin;
      return `wadouri:${new URL(value, `${apiOrigin}/`).toString()}`;
    } catch {
      return '';
    }
  }

  private buildViewerImageId(radiografia: VisorDicomRadiografia): string {
    if (radiografia.archivo instanceof Blob) return this.registerLocalFile(radiografia.archivo);
    return this.buildImageId(radiografia.wado_url ?? radiografia.url);
  }

  private registerLocalFile(file: Blob): string {
    const imageId = dicomUriLoader.fileManager.add(file);
    const index = this.localFileIndex(imageId);
    if (index !== null) this.localFileIndices.add(index);
    return imageId;
  }

  private releaseLocalFile(imageId: string): void {
    const index = this.localFileIndex(imageId);
    if (index === null || !this.localFileIndices.has(index)) return;
    dicomUriLoader.fileManager.remove(index);
    this.localFileIndices.delete(index);
  }

  private releaseLocalFiles(): void {
    for (const index of this.localFileIndices) dicomUriLoader.fileManager.remove(index);
    this.localFileIndices.clear();
  }

  private localFileIndex(imageId: string): number | null {
    const match = /^dicomfile:(\d+)(?:\?|$)/i.exec(imageId);
    if (!match) return null;
    const index = Number(match[1]);
    return Number.isInteger(index) && index >= 0 ? index : null;
  }

  private esArchivoDicomLocal(file: File): boolean {
    return (
      file.name.toLowerCase().endsWith('.dcm') ||
      file.type.toLowerCase() === 'application/dicom' ||
      file.type === ''
    );
  }

  private actualizarMetadataDicom(index: number): void {
    const viewerImage = this.viewerImages[index];
    if (!viewerImage) return;
    const modules = cornerstone.Enums.MetadataModules;
    let patient: unknown;
    let study: unknown;
    let series: unknown;
    let image: unknown;
    try {
      patient = cornerstone.metaData.get(modules.PATIENT, viewerImage.imageId);
      study = cornerstone.metaData.get(modules.GENERAL_STUDY, viewerImage.imageId);
      series = cornerstone.metaData.get(modules.GENERAL_SERIES, viewerImage.imageId);
      image = cornerstone.metaData.get(modules.GENERAL_IMAGE, viewerImage.imageId);
    } catch {
      // Algunos DICOM incompletos pueden mostrar píxeles aunque no expongan todos sus metadatos.
      return;
    }
    const patientRecord = this.isRecord(patient) ? patient : {};
    const studyRecord = this.isRecord(study) ? study : {};
    const seriesRecord = this.isRecord(series) ? series : {};
    const imageRecord = this.isRecord(image) ? image : {};
    const patientName = this.valueToText(patientRecord['patientName']);
    const patientId = this.valueToText(patientRecord['patientID']);
    const studyDate = this.formatMetadataDate(studyRecord['studyDate']);
    const modality = this.valueToText(seriesRecord['modality']);
    const sopInstanceUid = this.valueToText(imageRecord['sopInstanceUID']);
    const studyInstanceUid = this.valueToText(seriesRecord['studyInstanceUID']);
    const seriesInstanceUid = this.valueToText(seriesRecord['seriesInstanceUID']);
    const radiografia = viewerImage.radiografia;
    const metadata = this.isRecord(radiografia.metadata) ? radiografia.metadata : {};

    this.viewerImages[index] = {
      ...viewerImage,
      radiografia: {
        ...radiografia,
        ...(patientName ? { dicom_patient_name: patientName } : {}),
        ...(patientId ? { dicom_patient_id: patientId } : {}),
        ...(studyDate ? { dicom_study_date: studyDate } : {}),
        ...(modality ? { modality } : {}),
        ...(sopInstanceUid ? { sop_instance_uid: sopInstanceUid } : {}),
        ...(studyInstanceUid ? { study_instance_uid: studyInstanceUid } : {}),
        ...(seriesInstanceUid ? { series_instance_uid: seriesInstanceUid } : {}),
        metadata: {
          ...metadata,
          ...(patientName ? { patient_name: patientName } : {}),
          ...(patientId ? { patient_id: patientId } : {}),
          ...(studyDate ? { study_date: studyDate } : {}),
          ...(modality ? { modality } : {})
        }
      }
    };
  }

  private formatMetadataDate(value: unknown): string {
    if (this.isRecord(value)) {
      const year = Number(value['year']);
      const month = Number(value['month']);
      const day = Number(value['day']);
      if (Number.isInteger(year) && Number.isInteger(month) && Number.isInteger(day)) {
        return `${String(year).padStart(4, '0')}${String(month).padStart(2, '0')}${String(day).padStart(2, '0')}`;
      }
    }
    return this.valueToText(value);
  }

  private getRadiografias(): VisorDicomRadiografia[] {
    const raw = this.estudio?.radiografias ?? this.estudio?.imagenes;
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is VisorDicomRadiografia => this.isRecord(item));
  }

  private getRadiografiaValue(keys: string[]): string {
    const radiografia = this.currentRadiografia;
    if (!radiografia) return '';
    const metadata = this.isRecord(radiografia.metadata) ? radiografia.metadata : null;
    for (const key of keys) {
      const value = this.valueToText(radiografia[key] ?? metadata?.[key]);
      if (value) return value;
    }
    return '';
  }

  private isHallazgoTipo(value: unknown): value is HallazgoDicomTipo {
    return [
      'longitud',
      'angulo',
      'roi_rectangular',
      'roi_eliptica',
      'valor_pixel',
      'anotacion'
    ].includes(String(value));
  }

  private isRecord(value: unknown): value is UnknownRecord {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  private valueToText(value: unknown): string {
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return '';
  }

  private errorMessage(error: unknown, fallback: string): string {
    if (error instanceof Error && error.message.trim()) return error.message;
    if (this.isRecord(error)) {
      const message = this.valueToText(error['message']);
      if (message) return message;
    }
    return fallback;
  }
}
