import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Boletin } from './boletin';

describe('Boletin', () => {
  let component: Boletin;
  let fixture: ComponentFixture<Boletin>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Boletin],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(Boletin);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
