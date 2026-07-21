import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { SidebarEspecialista } from './sidebar-especialista';

describe('SidebarEspecialista', () => {
  let component: SidebarEspecialista;
  let fixture: ComponentFixture<SidebarEspecialista>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SidebarEspecialista],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(SidebarEspecialista);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
