import { Routes } from '@angular/router';
import { Index } from './index/index';
import { Boletin } from './index/boletin/boletin';
import { Contactos } from './index/contactos/contactos';
import { Nosotros } from './index/nosotros/nosotros';
import { Carteradeservicio } from './index/nosotros/carteradeservicio/carteradeservicio';
import { Historia } from './index/nosotros/historia/historia';
import { Vision } from './index/nosotros/mision/vision/vision';
import { Origrama } from './index/nosotros/origrama/origrama';
import { Servicios } from './index/servicios/servicios';
import { Anatomiapatologica } from './index/servicios/anatomiapatologica/anatomiapatologica';
import { Cirugia } from './index/servicios/cirugia/cirugia';
import { Consultaexterna } from './index/servicios/consultaexterna/consultaexterna';
import { Ecografia } from './index/servicios/ecografia/ecografia';
import { Emergencias } from './index/servicios/emergencias/emergencias';
import { Endoscopia } from './index/servicios/endoscopia/endoscopia';
import { Farmacia } from './index/servicios/farmacia/farmacia';
import { Hospitalizacion } from './index/servicios/hospitalizacion/hospitalizacion';
import { Laboratorioclinico } from './index/servicios/laboratorioclinico/laboratorioclinico';
import { Laboratoriodemicrobiologia } from './index/servicios/laboratoriodemicrobiologia/laboratoriodemicrobiologia';
import { Motilidaddigestiva } from './index/servicios/motilidaddigestiva/motilidaddigestiva';
import { Radiografia } from './index/servicios/radiografia/radiografia';
import { Serviciosocial } from './index/servicios/serviciosocial/serviciosocial';
import { Terapiaintensiva } from './index/servicios/terapiaintensiva/terapiaintensiva';
import { Login } from './login/login';

export const routes: Routes = [
  { path: '', component: Index },
  { path: 'nosotros', component: Nosotros },
  { path: 'nosotros/mision-vision', component: Vision },
  { path: 'nosotros/organigrama', component: Origrama },
  { path: 'nosotros/cartera-de-servicios', component: Carteradeservicio },
  { path: 'nosotros/historia', component: Historia },
  { path: 'servicios', component: Servicios },
  { path: 'servicios/anatomia-patologica', component: Anatomiapatologica },
  { path: 'servicios/cirugia', component: Cirugia },
  { path: 'servicios/consulta-externa', component: Consultaexterna },
  { path: 'servicios/ecografia', component: Ecografia },
  { path: 'servicios/emergencias', component: Emergencias },
  { path: 'servicios/endoscopia', component: Endoscopia },
  { path: 'servicios/farmacia', component: Farmacia },
  { path: 'servicios/hospitalizacion', component: Hospitalizacion },
  { path: 'servicios/laboratorio-clinico', component: Laboratorioclinico },
  { path: 'servicios/laboratorio-microbiologia', component: Laboratoriodemicrobiologia },
  { path: 'servicios/motilidad-digestiva', component: Motilidaddigestiva },
  { path: 'servicios/radiografia', component: Radiografia },
  { path: 'servicios/servicio-social', component: Serviciosocial },
  { path: 'servicios/terapia-intensiva', component: Terapiaintensiva },
  { path: 'boletin', component: Boletin },
  { path: 'contactos', component: Contactos },
  { path: 'login', component: Login },
  {
    path: 'int-admin',
    loadComponent: () => import('./int-admin/int-admin').then((m) => m.IntAdmin),
    children: [
      { path: '', redirectTo: 'dashboard', pathMatch: 'full' },
      {
        path: 'dashboard',
        loadComponent: () => import('./int-admin/dashboard/dashboard').then((m) => m.Dashboard),
      },
      {
        path: 'pacientes',
        loadComponent: () =>
          import('./int-admin/sidebar-admin/pacientes/pacientes').then((m) => m.Pacientes),
      },
      {
        path: 'medicos',
        loadComponent: () =>
          import('./int-admin/sidebar-admin/medicos/medicos').then((m) => m.Medicos),
      },
      {
        path: 'tecnicos',
        loadComponent: () =>
          import('./int-admin/sidebar-admin/tecnicos/tecnicos').then((m) => m.Tecnicos),
      },
      {
        path: 'especialistas',
        loadComponent: () =>
          import('./int-admin/sidebar-admin/especialistas/especialistas').then(
            (m) => m.Especialistas,
          ),
      },
      {
        path: 'informes',
        loadComponent: () =>
          import('./int-admin/sidebar-admin/informes/informes-admin').then((m) => m.InformesAdmin),
      },
    ],
  },
  {
    path: 'int-medico',
    loadComponent: () => import('./int-medico/int-medico').then((m) => m.IntMedico),
    children: [
      { path: '', redirectTo: 'citas', pathMatch: 'full' },
      {
        path: 'citas',
        loadComponent: () =>
          import('./int-medico/sidebar-medico/citas/citas').then((m) => m.Citas),
      },
      {
        path: 'reportes',
        loadComponent: () =>
          import('./int-medico/sidebar-medico/reportes/reportes').then((m) => m.Reportes),
      },
      {
        path: 'dicom',
        loadComponent: () =>
          import('./int-medico/sidebar-medico/dicom/dicom').then((m) => m.Dicom),
      },
    ],
  },
  {
    path: 'int-tecnico',
    loadComponent: () => import('./int-tecnico/int-tecnico').then((m) => m.IntTecnico),
    children: [
      { path: '', redirectTo: 'ordenes', pathMatch: 'full' },
      {
        path: 'ordenes',
        loadComponent: () =>
          import('./int-tecnico/sidebar-tecnico/ordenes-tecnico/ordenes-tecnico').then(
            (m) => m.OrdenesTecnico,
          ),
      },
    ],
  },
  {
    path: 'int-especialista',
    loadComponent: () => import('./int-especialista/int-especialista').then((m) => m.IntEspecialista),
    children: [
      { path: '', redirectTo: 'estudios', pathMatch: 'full' },
      {
        path: 'estudios',
        loadComponent: () =>
          import(
            './int-especialista/sidebar-especialista/estudios-especialista/estudios-especialista'
          ).then((m) => m.EstudiosEspecialista),
      },
    ],
  },
];
