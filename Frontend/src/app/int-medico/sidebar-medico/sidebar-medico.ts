import { Component, Input, Output, EventEmitter } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';

@Component({
  selector: 'app-sidebar-medico',
  standalone: true,
  imports: [CommonModule, RouterModule],
  templateUrl: './sidebar-medico.html',
  styleUrl: './sidebar-medico.scss'
})
export class SidebarMedico {
  @Input() open = false;
  @Output() readonly closeMenu = new EventEmitter<void>();
}
