import { CommonModule } from '@angular/common';
import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Header } from "./header/header";
import { RevealOnScrollDirective } from '../shared/reveal-on-scroll.directive';

interface ServiceLink {
  value: string;
  label: string;
}

interface ServiceGroup {
  title: string;
  icon: 'imaging' | 'lab' | 'care' | 'critical' | 'support';
  items: ServiceLink[];
}

@Component({
  selector: 'app-index',
  imports: [CommonModule, RouterLink, Header, RevealOnScrollDirective],
  templateUrl: './index.html',
  styleUrls: ['./index.scss'],
})
export class Index {
  protected readonly requisitos = [
    'Hoja de referencia original y 2 fotocopias, llenada en un hospital de primer o segundo nivel.',
    'Fotocopia de adscripción al SUS.',
    'Fotocopia de cédula de identidad.',
  ];

  protected procedureImages: string[] = ['/SUS.jpg', '/Ins.jpg'];
  protected procIndex = 0;

  protected prevProc() {
    this.procIndex = (this.procIndex - 1 + this.procedureImages.length) % this.procedureImages.length;
  }

  protected nextProc() {
    this.procIndex = (this.procIndex + 1) % this.procedureImages.length;
  }

  protected goToProc(i: number) {
    if (i >= 0 && i < this.procedureImages.length) this.procIndex = i;
  }

  protected readonly serviceGroups: ServiceGroup[] = [
    {
      title: 'Diagnóstico por imágenes',
      icon: 'imaging',
      items: [
        { value: 'radiografia', label: 'Radiografía y tomografía' },
        { value: 'ecografia', label: 'Ecografía' },
        { value: 'anatomia-patologica', label: 'Anatomía Patológica' },
      ],
    },
    {
      title: 'Laboratorio',
      icon: 'lab',
      items: [
        { value: 'laboratorio-clinico', label: 'Laboratorio Clínico' },
        { value: 'laboratorio-microbiologia', label: 'Laboratorio de Microbiología' },
      ],
    },
    {
      title: 'Atención y procedimientos',
      icon: 'care',
      items: [
        { value: 'endoscopia', label: 'Endoscopia' },
        { value: 'cirugia', label: 'Cirugía' },
        { value: 'consulta-externa', label: 'Consulta Externa' },
        { value: 'motilidad-digestiva', label: 'Motilidad Digestiva' },
      ],
    },
    {
      title: 'Hospitalización y cuidados críticos',
      icon: 'critical',
      items: [
        { value: 'hospitalizacion', label: 'Hospitalización' },
        { value: 'terapia-intensiva', label: 'Terapia Intensiva' },
        { value: 'emergencias', label: 'Emergencias' },
      ],
    },
    {
      title: 'Apoyo al paciente',
      icon: 'support',
      items: [
        { value: 'servicio-social', label: 'Servicio Social' },
        { value: 'farmacia', label: 'Farmacia' },
      ],
    },
  ];

  protected readonly boletin = [
    {
      tag: 'Proyección a la comunidad',
      title: 'Municipio de Caranavi',
      body: 'Acciones de atención médica especializada en poblaciones vulnerables.',
    },
    {
      tag: 'Capacitación',
      title: 'Motivación y liderazgo',
      body: 'Mejoramiento de la atención al cliente, liderazgo y trabajo en equipo.',
    },
    {
      tag: 'Cáncer colo-rectal',
      title: 'Prevención y diagnóstico oportuno',
      body: 'Orientación clínica para mejorar la detección temprana de patología digestiva.',
    },
  ];
}
