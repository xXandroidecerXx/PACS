import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Consultaexterna } from './consultaexterna';

describe('Consultaexterna', () => {
  let component: Consultaexterna;
  let fixture: ComponentFixture<Consultaexterna>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Consultaexterna],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(Consultaexterna);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
