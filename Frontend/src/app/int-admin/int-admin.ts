import { Component, ViewEncapsulation } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { HeaderAdmin } from './header-admin/header-admin';
import { SidebarAdmin } from './sidebar-admin/sidebar-admin';

@Component({
  selector: 'app-int-admin',
  standalone: true,
  imports: [CommonModule, RouterModule, HeaderAdmin, SidebarAdmin],
  templateUrl: './int-admin.html',
  styleUrl: './int-admin.scss',
  encapsulation: ViewEncapsulation.None
})
export class IntAdmin {
  sidebarOpen = false;
}
