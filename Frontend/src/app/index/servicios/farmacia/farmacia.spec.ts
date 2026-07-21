import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Farmacia } from './farmacia';

describe('Farmacia', () => {
  let component: Farmacia;
  let fixture: ComponentFixture<Farmacia>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Farmacia],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(Farmacia);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
