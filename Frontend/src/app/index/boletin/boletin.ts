import { Component } from '@angular/core';
import { Header } from '../header/header';
import { RevealOnScrollDirective } from '../../shared/reveal-on-scroll.directive';

@Component({
  selector: 'app-boletin',
  imports: [Header, RevealOnScrollDirective],
  templateUrl: './boletin.html',
  styleUrl: './boletin.scss',
})
export class Boletin {

}
