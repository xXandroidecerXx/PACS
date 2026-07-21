import { Component, Input, Output, EventEmitter } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink, RouterLinkActive } from '@angular/router';

@Component({
  selector: 'app-sidebar-especialista',
  standalone: true,
  imports: [CommonModule, RouterLink, RouterLinkActive],
  templateUrl: './sidebar-especialista.html',
  styleUrl: './sidebar-especialista.scss',
})
export class SidebarEspecialista {
  @Input() open = false;
  @Output() readonly closeMenu = new EventEmitter<void>();
}
