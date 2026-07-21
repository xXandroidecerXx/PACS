import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Origrama } from './origrama';

describe('Origrama', () => {
  let component: Origrama;
  let fixture: ComponentFixture<Origrama>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Origrama],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(Origrama);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
