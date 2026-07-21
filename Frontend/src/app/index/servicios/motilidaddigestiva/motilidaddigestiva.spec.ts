import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Motilidaddigestiva } from './motilidaddigestiva';

describe('Motilidaddigestiva', () => {
  let component: Motilidaddigestiva;
  let fixture: ComponentFixture<Motilidaddigestiva>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Motilidaddigestiva],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(Motilidaddigestiva);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
