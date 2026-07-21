import { Component, ViewEncapsulation } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { HeaderAdmin } from '../int-admin/header-admin/header-admin';
import { SidebarMedico } from './sidebar-medico/sidebar-medico';

@Component({
  selector: 'app-int-medico',
  standalone: true,
  imports: [CommonModule, RouterModule, HeaderAdmin, SidebarMedico],
  templateUrl: './int-medico.html',
  styleUrl: './int-medico.scss',
  encapsulation: ViewEncapsulation.None
})
export class IntMedico {
  sidebarOpen = false;
}
