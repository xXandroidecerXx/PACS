import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { SidebarMedico } from './sidebar-medico';

describe('SidebarMedico', () => {
  let component: SidebarMedico;
  let fixture: ComponentFixture<SidebarMedico>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SidebarMedico],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(SidebarMedico);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
