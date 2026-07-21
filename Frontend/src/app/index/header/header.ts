import { CommonModule } from '@angular/common';
import { Component, ElementRef, HostListener } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink, RouterLinkActive } from '@angular/router';

@Component({
  selector: 'app-header',
  imports: [CommonModule, FormsModule, RouterLink, RouterLinkActive],
  templateUrl: './header.html',
  styleUrls: ['./header.scss'],
})
export class Header {
  protected openDropdown: string | null = null;

  constructor(private elementRef: ElementRef<HTMLElement>) {}

  protected toggleDropdown(name: string, event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.openDropdown = this.openDropdown === name ? null : name;
  }

  protected closeDropdown(): void {
    this.openDropdown = null;
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (!this.elementRef.nativeElement.contains(event.target as Node)) {
      this.openDropdown = null;
    }
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.openDropdown = null;
  }

  protected title = 'INSTITUTO DE GASTROENTEROLOGIA BOLIVIANO JAPONES';
  protected button = true;
  protected nosotros = [
    { value: 'mision-vision', label: 'Misión / Visión' },
    { value: 'organigrama', label: 'Organigrama' },
    { value: 'cartera-de-servicios', label: 'Cartera de Servicios' },
    { value: 'historia', label: 'Historia' },
  ];
  protected selecciones = '';
  protected servicios = [
    { value: 'anatomia-patologica', label: 'Anatomía Patológica' },
    { value: 'cirugia', label: 'Cirugía' },
    { value: 'consulta-externa', label: 'Consulta Externa' },
    { value: 'ecografia', label: 'Ecografía' },
    { value: 'emergencias', label: 'Emergencias' },
    { value: 'endoscopia', label: 'Endoscopia' },
    { value: 'hospitalizacion', label: 'Hospitalización' },
    { value: 'laboratorio-clinico', label: 'Laboratorio Clínico' },
    { value: 'laboratorio-microbiologia', label: 'Laboratorio de Microbiología' },
    { value: 'motilidad-digestiva', label: 'Motilidad Digestiva' },
    { value: 'radiografia', label: 'Radiografía' },
    { value: 'servicio-social', label: 'Servicio Social' },
    { value: 'terapia-intensiva', label: 'Terapia Intensiva' },
    { value: 'farmacia', label: 'Farmacia' },
  ];
  protected reservas = [
    { value: 'tutorial', label: 'Tutorial' },
    { value: 'reservaenlinea', label: 'Reserva en Línea' },
  ];
}
