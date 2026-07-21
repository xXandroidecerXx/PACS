import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { IntEspecialista } from './int-especialista';

describe('IntEspecialista', () => {
  let component: IntEspecialista;
  let fixture: ComponentFixture<IntEspecialista>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [IntEspecialista],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(IntEspecialista);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
