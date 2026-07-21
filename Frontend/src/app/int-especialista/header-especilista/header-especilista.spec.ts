import { ComponentFixture, TestBed } from '@angular/core/testing';

import { HeaderEspecilista } from './header-especilista';

describe('HeaderEspecilista', () => {
  let component: HeaderEspecilista;
  let fixture: ComponentFixture<HeaderEspecilista>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HeaderEspecilista]
    })
    .compileComponents();

    fixture = TestBed.createComponent(HeaderEspecilista);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
