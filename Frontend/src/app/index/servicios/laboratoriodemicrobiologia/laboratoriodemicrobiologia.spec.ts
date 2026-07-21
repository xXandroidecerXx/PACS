import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Laboratoriodemicrobiologia } from './laboratoriodemicrobiologia';

describe('Laboratoriodemicrobiologia', () => {
  let component: Laboratoriodemicrobiologia;
  let fixture: ComponentFixture<Laboratoriodemicrobiologia>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Laboratoriodemicrobiologia],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(Laboratoriodemicrobiologia);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
