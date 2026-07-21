import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Laboratorioclinico } from './laboratorioclinico';

describe('Laboratorioclinico', () => {
  let component: Laboratorioclinico;
  let fixture: ComponentFixture<Laboratorioclinico>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Laboratorioclinico],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(Laboratorioclinico);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
