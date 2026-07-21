import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Ecografia } from './ecografia';

describe('Ecografia', () => {
  let component: Ecografia;
  let fixture: ComponentFixture<Ecografia>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Ecografia],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(Ecografia);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
