import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Carteradeservicio } from './carteradeservicio';

describe('Carteradeservicio', () => {
  let component: Carteradeservicio;
  let fixture: ComponentFixture<Carteradeservicio>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Carteradeservicio],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(Carteradeservicio);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
