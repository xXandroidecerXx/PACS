import { CommonModule } from '@angular/common';
import { Component } from '@angular/core';

import {
  HallazgoDicom,
  Visor,
  VisorDicomEstudio,
  VisorDicomRadiografia
} from '../../../visor/visor';

@Component({
  selector: 'app-dicom',
  standalone: true,
  imports: [CommonModule, Visor],
  templateUrl: './dicom.html',
  styleUrls: ['./dicom.scss']
})
export class Dicom {
  estudioLocal: VisorDicomEstudio | null = null;
  hallazgosLocales: HallazgoDicom[] = [];
  isDragging = false;

  onFileSelected(event: Event, append = false): void {
    const input = event.target as HTMLInputElement;
    this.loadFiles(Array.from(input.files ?? []), append);
    input.value = '';
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    this.isDragging = true;
  }

  onDragLeave(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.isDragging = false;
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.isDragging = false;
    this.loadFiles(Array.from(event.dataTransfer?.files ?? []), Boolean(this.estudioLocal));
  }

  loadFiles(files: File[], append = false): void {
    const dicomFiles = files.filter((file) => this.esArchivoDicom(file));
    if (dicomFiles.length === 0) {
      window.alert('Por favor seleccione archivos DICOM válidos (.dcm).');
      return;
    }

    const existing = append ? this.estudioLocal?.radiografias ?? [] : [];
    const radiografias: VisorDicomRadiografia[] = [
      ...existing,
      ...dicomFiles.map((file) => ({
        archivo: file,
        original_filename: file.name
      }))
    ];

    this.hallazgosLocales = append ? this.hallazgosLocales : [];
    this.estudioLocal = {
      estudio_id: this.estudioLocal?.estudio_id ?? -Date.now(),
      paciente: 'Paciente DICOM',
      tipo_estudio: 'Estudio DICOM local',
      radiografias
    };
  }

  actualizarHallazgos(hallazgos: HallazgoDicom[]): void {
    this.hallazgosLocales = hallazgos.map((hallazgo) => ({
      ...hallazgo,
      coordenadas: hallazgo.coordenadas.map((point) => [...point]),
      medicion: { ...hallazgo.medicion }
    }));
  }

  exitViewer(): void {
    this.estudioLocal = null;
    this.hallazgosLocales = [];
    this.isDragging = false;
  }

  private esArchivoDicom(file: File): boolean {
    return (
      file.name.toLowerCase().endsWith('.dcm') ||
      file.type.toLowerCase() === 'application/dicom' ||
      file.type === ''
    );
  }
}
