import { Component, ViewEncapsulation } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { HeaderEspecilista } from './header-especilista/header-especilista';
import { SidebarEspecialista } from './sidebar-especialista/sidebar-especialista';

@Component({
  selector: 'app-int-especialista',
  standalone: true,
  imports: [RouterOutlet, HeaderEspecilista, SidebarEspecialista],
  templateUrl: './int-especialista.html',
  styleUrl: './int-especialista.scss',
  encapsulation: ViewEncapsulation.None
})
export class IntEspecialista {
  sidebarOpen = false;
}
