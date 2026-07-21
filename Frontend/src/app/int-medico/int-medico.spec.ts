import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { IntMedico } from './int-medico';

describe('IntMedico', () => {
  let component: IntMedico;
  let fixture: ComponentFixture<IntMedico>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [IntMedico],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(IntMedico);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
