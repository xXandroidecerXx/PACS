import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Endoscopia } from './endoscopia';

describe('Endoscopia', () => {
  let component: Endoscopia;
  let fixture: ComponentFixture<Endoscopia>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Endoscopia],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(Endoscopia);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
