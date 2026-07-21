import { Component, ChangeDetectorRef, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { Subject, Subscription } from 'rxjs';
import { debounceTime, distinctUntilChanged } from 'rxjs/operators';
import { LettersOnlyDirective } from '../../../shared/directives';
import { ConfirmDialog } from '../../../shared/confirm-dialog/confirm-dialog';
import { paginate, sortByKey, totalPages, SortDirection } from '../../../shared/list-utils';

interface Medico {
  medico_id: number;
  usuario_id: number;
  username: string;
  nombre: string;
  apellido: string;
  consultorio: string | null;
  estado: boolean;
}

type SortKey = 'medico_id' | 'apellido' | 'consultorio';

@Component({
  selector: 'app-medicos',
  standalone: true,
  imports: [CommonModule, FormsModule, LettersOnlyDirective, ConfirmDialog],
  templateUrl: './medicos.html',
  styleUrl: './medicos.scss'
})
export class Medicos implements OnInit, OnDestroy {
  medicoForm = { username: '', password: '', nombre: '', apellido: '', consultorio: '' };
  notification: { type: 'success' | 'error', message: string } | null = null;
  isSaving = false;

  medicosList: Medico[] = [];
  editingId: number | null = null;

  searchTerm = '';
  isLoading = true;
  loadError: string | null = null;

  sortKey: SortKey = 'apellido';
  sortDir: SortDirection = 'asc';

  page = 1;
  readonly pageSize = 10;

  deletingId: number | null = null;
  togglingId: number | null = null;
  confirmTarget: Medico | null = null;

  private readonly search$ = new Subject<string>();
  private searchSub?: Subscription;

  constructor(private http: HttpClient, private cdr: ChangeDetectorRef) {}

  ngOnInit() {
    this.searchSub = this.search$.pipe(debounceTime(300), distinctUntilChanged()).subscribe((term) => {
      this.searchTerm = term;
      this.page = 1;
      this.cdr.detectChanges();
    });
    this.cargarMedicos();
  }

  ngOnDestroy() {
    this.searchSub?.unsubscribe();
  }

  onSearchChange(term: string) {
    this.search$.next(term);
  }

  cargarMedicos() {
    this.isLoading = true;
    this.loadError = null;
    this.http.get<any>('https://api.varnetta.com/api/medicos').subscribe({
      next: (res) => {
        this.isLoading = false;
        if (res.success) {
          this.medicosList = res.medicos;
          this.cdr.detectChanges();
        }
      },
      error: () => {
        this.isLoading = false;
        this.loadError = 'No se pudo cargar la lista de médicos. Verifica tu conexión.';
        this.cdr.detectChanges();
      }
    });
  }

  get filteredList(): Medico[] {
    const term = this.searchTerm.trim().toLowerCase();
    if (!term) return this.medicosList;
    return this.medicosList.filter((m) =>
      `${m.nombre} ${m.apellido} ${m.username} ${m.consultorio ?? ''}`.toLowerCase().includes(term)
    );
  }

  get sortedList(): Medico[] {
    return sortByKey(this.filteredList, this.sortKey, this.sortDir);
  }

  get pagedList(): Medico[] {
    return paginate(this.sortedList, this.page, this.pageSize);
  }

  get totalPages(): number {
    return totalPages(this.filteredList.length, this.pageSize);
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

  saveMedico() {
    this.isSaving = true;
    this.notification = null;

    const request = this.editingId
      ? this.http.put<any>(`https://api.varnetta.com/api/medicos/${this.editingId}`, this.medicoForm)
      : this.http.post<any>('https://api.varnetta.com/api/medicos', this.medicoForm);

    request.subscribe({
      next: (response) => {
        this.isSaving = false;
        this.notification = { type: 'success', message: response.message };
        this.cancelEdit();
        this.cargarMedicos();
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

  editMedico(m: Medico) {
    this.editingId = m.medico_id;
    this.medicoForm = { username: m.username, password: '', nombre: m.nombre, apellido: m.apellido, consultorio: m.consultorio ?? '' };
    this.cdr.detectChanges();
  }

  cancelEdit() {
    this.editingId = null;
    this.medicoForm = { username: '', password: '', nombre: '', apellido: '', consultorio: '' };
    this.cdr.detectChanges();
  }

  requestDelete(m: Medico) {
    this.confirmTarget = m;
  }

  cancelDelete() {
    this.confirmTarget = null;
  }

  confirmDelete() {
    const target = this.confirmTarget;
    if (!target) return;
    this.deletingId = target.medico_id;
    this.http.delete<any>(`https://api.varnetta.com/api/medicos/${target.medico_id}`).subscribe({
      next: () => {
        this.deletingId = null;
        this.confirmTarget = null;
        this.notification = { type: 'success', message: 'Médico eliminado correctamente.' };
        this.cargarMedicos();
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

  toggleEstado(m: Medico) {
    this.togglingId = m.usuario_id;
    this.http.put<any>(`https://api.varnetta.com/api/usuarios/${m.usuario_id}/estado`, {}).subscribe({
      next: () => {
        this.togglingId = null;
        this.notification = { type: 'success', message: `${m.nombre} ${m.apellido} ahora está ${!m.estado ? 'activo' : 'inactivo'}.` };
        this.cargarMedicos();
        setTimeout(() => { this.notification = null; this.cdr.detectChanges(); }, 4000);
      },
      error: (err) => {
        this.togglingId = null;
        this.notification = { type: 'error', message: err.error?.message || 'No se pudo cambiar el estado.' };
        this.cdr.detectChanges();
        setTimeout(() => { this.notification = null; this.cdr.detectChanges(); }, 4000);
      }
    });
  }
}
