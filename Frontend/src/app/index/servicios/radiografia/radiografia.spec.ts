import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Radiografia } from './radiografia';

describe('Radiografia', () => {
  let component: Radiografia;
  let fixture: ComponentFixture<Radiografia>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Radiografia],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(Radiografia);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
