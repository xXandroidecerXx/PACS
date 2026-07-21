import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { IntTecnico } from './int-tecnico';

describe('IntTecnico', () => {
  let component: IntTecnico;
  let fixture: ComponentFixture<IntTecnico>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [IntTecnico],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(IntTecnico);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
