import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Hospitalizacion } from './hospitalizacion';

describe('Hospitalizacion', () => {
  let component: Hospitalizacion;
  let fixture: ComponentFixture<Hospitalizacion>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Hospitalizacion],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(Hospitalizacion);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
