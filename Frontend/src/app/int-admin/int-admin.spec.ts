import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { IntAdmin } from './int-admin';

describe('IntAdmin', () => {
  let component: IntAdmin;
  let fixture: ComponentFixture<IntAdmin>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [IntAdmin],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(IntAdmin);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
