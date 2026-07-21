import { Component, Input, Output, EventEmitter } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';

@Component({
  selector: 'app-sidebar-tecnico',
  standalone: true,
  imports: [CommonModule, RouterModule],
  templateUrl: './sidebar-tecnico.html',
  styleUrls: ['./sidebar-tecnico.scss']
})
export class SidebarTecnico {
  @Input() open = false;
  @Output() readonly closeMenu = new EventEmitter<void>();
}
