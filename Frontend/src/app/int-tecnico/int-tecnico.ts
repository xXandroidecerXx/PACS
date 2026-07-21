import { Component, ViewEncapsulation } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { HeaderAdmin } from '../int-admin/header-admin/header-admin';
import { SidebarTecnico } from './sidebar-tecnico/sidebar-tecnico';

@Component({
  selector: 'app-int-tecnico',
  standalone: true,
  imports: [CommonModule, RouterModule, HeaderAdmin, SidebarTecnico],
  templateUrl: './int-tecnico.html',
  styleUrl: './int-tecnico.scss',
  encapsulation: ViewEncapsulation.None
})
export class IntTecnico {
  sidebarOpen = false;
}
