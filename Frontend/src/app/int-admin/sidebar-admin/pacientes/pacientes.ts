import { Component, ChangeDetectorRef, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { Subject, Subscription } from 'rxjs';
import { debounceTime, distinctUntilChanged, switchMap, catchError } from 'rxjs/operators';
import { of } from 'rxjs';
import { LettersOnlyDirective, NumbersOnlyDirective } from '../../../shared/directives';
import { ConfirmDialog } from '../../../shared/confirm-dialog/confirm-dialog';
import { paginate, sortByKey, totalPages, SortDirection } from '../../../shared/list-utils';

interface Paciente {
  historia: number;
  ci: string;
  nombre: string;
  apellido: string;
  fecha_nac: string;
  sexo: string;
}

type SortKey = 'historia' | 'ci' | 'apellido' | 'fecha_nac';

@Component({
  selector: 'app-pacientes',
  standalone: true,
  imports: [CommonModule, FormsModule, LettersOnlyDirective, NumbersOnlyDirective, ConfirmDialog],
  templateUrl: './pacientes.html',
  styleUrl: './pacientes.scss'
})
export class Pacientes implements OnInit, OnDestroy {
  pacienteForm = { historia: '', ci: '', nombre: '', apellido: '', fecha_nac: '', sexo: '' };
  notification: { type: 'success' | 'error', message: string } | null = null;
  isSaving = false;

  pacientesList: Paciente[] = [];
  editingId: number | null = null;

  searchTerm = '';
  isLoading = true;
  loadError: string | null = null;

  sortKey: SortKey = 'apellido';
  sortDir: SortDirection = 'asc';

  page = 1;
  readonly pageSize = 10;

  deletingId: number | null = null;
  confirmTarget: Paciente | null = null;

  private readonly search$ = new Subject<string>();
  private searchSub?: Subscription;

  constructor(private http: HttpClient, private cdr: ChangeDetectorRef) {}

  ngOnInit() {
    this.searchSub = this.search$
      .pipe(
        debounceTime(300),
        distinctUntilChanged(),
        switchMap((term) => {
          this.isLoading = true;
          this.loadError = null;
          this.cdr.detectChanges();
          const url = term
            ? `https://api.varnetta.com/api/pacientes?q=${encodeURIComponent(term)}`
            : 'https://api.varnetta.com/api/pacientes';
          return this.http.get<any>(url).pipe(catchError(() => of(null)));
        })
      )
      .subscribe((res) => {
        this.isLoading = false;
        if (res && res.success) {
          this.pacientesList = res.pacientes;
          this.page = 1;
        } else {
          this.loadError = 'No se pudo cargar la lista de pacientes.';
        }
        this.cdr.detectChanges();
      });

    this.cargarPacientes();
  }

  ngOnDestroy() {
    this.searchSub?.unsubscribe();
  }

  onSearchChange(term: string) {
    this.searchTerm = term;
    this.search$.next(term);
  }

  cargarPacientes() {
    this.isLoading = true;
    this.loadError = null;
    const url = this.searchTerm
      ? `https://api.varnetta.com/api/pacientes?q=${encodeURIComponent(this.searchTerm)}`
      : 'https://api.varnetta.com/api/pacientes';
    this.http.get<any>(url).subscribe({
      next: (res) => {
        this.isLoading = false;
        if (res.success) {
          this.pacientesList = res.pacientes;
          this.cdr.detectChanges();
        }
      },
      error: () => {
        this.isLoading = false;
        this.loadError = 'No se pudo cargar la lista de pacientes. Verifica tu conexión.';
        this.cdr.detectChanges();
      }
    });
  }

  get sortedList(): Paciente[] {
    return sortByKey(this.pacientesList, this.sortKey, this.sortDir);
  }

  get pagedList(): Paciente[] {
    return paginate(this.sortedList, this.page, this.pageSize);
  }

  get totalPages(): number {
    return totalPages(this.pacientesList.length, this.pageSize);
  }

  setSort(key: SortKey) {
    if (this.sortKey === key) {
      this.sortDir = this.sortDir === 'asc' ? 'desc' : 'asc';
    } else {
      this.sortKey = key;
      this.sortDir = 'asc';
    }
    this.page = 1;
  }

  onSortSelect(value: string) {
    const [key, dir] = value.split(':') as [SortKey, SortDirection];
    this.sortKey = key;
    this.sortDir = dir;
    this.page = 1;
  }

  goToPage(page: number) {
    if (page < 1 || page > this.totalPages) return;
    this.page = page;
  }

  savePaciente() {
    this.isSaving = true;
    this.notification = null;

    const request = this.editingId
      ? this.http.put<any>(`https://api.varnetta.com/api/pacientes/${this.editingId}`, this.pacienteForm)
      : this.http.post<any>('https://api.varnetta.com/api/pacientes', this.pacienteForm);

    request.subscribe({
      next: (response) => {
        this.isSaving = false;
        this.notification = { type: 'success', message: response.message };
        this.cancelEdit();
        this.cargarPacientes();
        setTimeout(() => { this.notification = null; this.cdr.detectChanges(); }, 4000);
      },
      error: (err) => {
        this.isSaving = false;
        this.notification = { type: 'error', message: err.error?.message || 'Error del servidor' };
        this.cdr.detectChanges();
        setTimeout(() => { this.notification = null; this.cdr.detectChanges(); }, 4000);
      }
    });
  }

  editPaciente(p: Paciente) {
    this.editingId = p.historia;
    this.pacienteForm = { ...p, historia: String(p.historia) };
    this.cdr.detectChanges();
  }

  cancelEdit() {
    this.editingId = null;
    this.pacienteForm = { historia: '', ci: '', nombre: '', apellido: '', fecha_nac: '', sexo: '' };
    this.cdr.detectChanges();
  }

  requestDelete(p: Paciente) {
    this.confirmTarget = p;
  }

  cancelDelete() {
    this.confirmTarget = null;
  }

  confirmDelete() {
    const target = this.confirmTarget;
    if (!target) return;
    this.deletingId = target.historia;
    this.http.delete<any>(`https://api.varnetta.com/api/pacientes/${target.historia}`).subscribe({
      next: () => {
        this.deletingId = null;
        this.confirmTarget = null;
        this.notification = { type: 'success', message: 'Paciente eliminado correctamente.' };
        this.cargarPacientes();
        setTimeout(() => { this.notification = null; this.cdr.detectChanges(); }, 4000);
      },
      error: (err) => {
        this.deletingId = null;
        this.confirmTarget = null;
        this.notification = { type: 'error', message: err.error?.message || 'Error al eliminar' };
        this.cdr.detectChanges();
        setTimeout(() => { this.notification = null; this.cdr.detectChanges(); }, 4000);
      }
    });
  }
}
