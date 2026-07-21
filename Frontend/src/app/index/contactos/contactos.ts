import { Component } from '@angular/core';
import { Header } from '../header/header';
import { RevealOnScrollDirective } from '../../shared/reveal-on-scroll.directive';

@Component({
  selector: 'app-contactos',
  imports: [Header, RevealOnScrollDirective],
  templateUrl: './contactos.html',
  styleUrl: './contactos.scss',
})
export class Contactos {

}
