import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Terapiaintensiva } from './terapiaintensiva';

describe('Terapiaintensiva', () => {
  let component: Terapiaintensiva;
  let fixture: ComponentFixture<Terapiaintensiva>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Terapiaintensiva],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(Terapiaintensiva);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
