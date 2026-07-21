import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Serviciosocial } from './serviciosocial';

describe('Serviciosocial', () => {
  let component: Serviciosocial;
  let fixture: ComponentFixture<Serviciosocial>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Serviciosocial],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(Serviciosocial);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
