import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Anatomiapatologica } from './anatomiapatologica';

describe('Anatomiapatologica', () => {
  let component: Anatomiapatologica;
  let fixture: ComponentFixture<Anatomiapatologica>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Anatomiapatologica],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(Anatomiapatologica);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
