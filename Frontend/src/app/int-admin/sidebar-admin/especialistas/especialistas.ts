import { Component, ChangeDetectorRef, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { Subject, Subscription } from 'rxjs';
import { debounceTime, distinctUntilChanged } from 'rxjs/operators';
import { LettersOnlyDirective } from '../../../shared/directives';
import { ConfirmDialog } from '../../../shared/confirm-dialog/confirm-dialog';
import { paginate, sortByKey, totalPages, SortDirection } from '../../../shared/list-utils';

interface Especialista {
  especialista_id: number;
  usuario_id: number;
  username: string;
  nombre: string;
  apellido: string;
  especialidad: string | null;
  estado: boolean;
}

type SortKey = 'especialista_id' | 'apellido' | 'especialidad';

@Component({
  selector: 'app-especialistas',
  standalone: true,
  imports: [CommonModule, FormsModule, LettersOnlyDirective, ConfirmDialog],
  templateUrl: './especialistas.html',
  styleUrl: './especialistas.scss'
})
export class Especialistas implements OnInit, OnDestroy {
  especialistaForm = { username: '', password: '', nombre: '', apellido: '', especialidad: '' };
  notification: { type: 'success' | 'error', message: string } | null = null;
  isSaving = false;

  especialistasList: Especialista[] = [];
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
  confirmTarget: Especialista | null = null;

  private readonly search$ = new Subject<string>();
  private searchSub?: Subscription;

  constructor(private http: HttpClient, private cdr: ChangeDetectorRef) {}

  ngOnInit() {
    this.searchSub = this.search$.pipe(debounceTime(300), distinctUntilChanged()).subscribe((term) => {
      this.searchTerm = term;
      this.page = 1;
      this.cdr.detectChanges();
    });
    this.cargarEspecialistas();
  }

  ngOnDestroy() {
    this.searchSub?.unsubscribe();
  }

  onSearchChange(term: string) {
    this.search$.next(term);
  }

  cargarEspecialistas() {
    this.isLoading = true;
    this.loadError = null;
    this.http.get<any>('https://api.varnetta.com/api/especialistas').subscribe({
      next: (res) => {
        this.isLoading = false;
        if (res.success) {
          this.especialistasList = res.especialistas;
          this.cdr.detectChanges();
        }
      },
      error: () => {
        this.isLoading = false;
        this.loadError = 'No se pudo cargar la lista de especialistas. Verifica tu conexión.';
        this.cdr.detectChanges();
      }
    });
  }

  get filteredList(): Especialista[] {
    const term = this.searchTerm.trim().toLowerCase();
    if (!term) return this.especialistasList;
    return this.especialistasList.filter((e) =>
      `${e.nombre} ${e.apellido} ${e.username} ${e.especialidad ?? ''}`.toLowerCase().includes(term)
    );
  }

  get sortedList(): Especialista[] {
    return sortByKey(this.filteredList, this.sortKey, this.sortDir);
  }

  get pagedList(): Especialista[] {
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

  saveEspecialista() {
    this.isSaving = true;
    this.notification = null;

    const request = this.editingId
      ? this.http.put<any>(`https://api.varnetta.com/api/especialistas/${this.editingId}`, this.especialistaForm)
      : this.http.post<any>('https://api.varnetta.com/api/especialistas', this.especialistaForm);

    request.subscribe({
      next: (response) => {
        this.isSaving = false;
        this.notification = { type: 'success', message: response.message };
        this.cancelEdit();
        this.cargarEspecialistas();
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

  editEspecialista(e: Especialista) {
    this.editingId = e.especialista_id;
    this.especialistaForm = { username: e.username, password: '', nombre: e.nombre, apellido: e.apellido, especialidad: e.especialidad ?? '' };
    this.cdr.detectChanges();
  }

  cancelEdit() {
    this.editingId = null;
    this.especialistaForm = { username: '', password: '', nombre: '', apellido: '', especialidad: '' };
    this.cdr.detectChanges();
  }

  requestDelete(e: Especialista) {
    this.confirmTarget = e;
  }

  cancelDelete() {
    this.confirmTarget = null;
  }

  confirmDelete() {
    const target = this.confirmTarget;
    if (!target) return;
    this.deletingId = target.especialista_id;
    this.http.delete<any>(`https://api.varnetta.com/api/especialistas/${target.especialista_id}`).subscribe({
      next: () => {
        this.deletingId = null;
        this.confirmTarget = null;
        this.notification = { type: 'success', message: 'Especialista eliminado correctamente.' };
        this.cargarEspecialistas();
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

  toggleEstado(e: Especialista) {
    this.togglingId = e.usuario_id;
    this.http.put<any>(`https://api.varnetta.com/api/usuarios/${e.usuario_id}/estado`, {}).subscribe({
      next: () => {
        this.togglingId = null;
        this.notification = { type: 'success', message: `${e.nombre} ${e.apellido} ahora está ${!e.estado ? 'activo' : 'inactivo'}.` };
        this.cargarEspecialistas();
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
