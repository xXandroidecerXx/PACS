import { Component, ChangeDetectorRef, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { Subject, Subscription } from 'rxjs';
import { debounceTime, distinctUntilChanged } from 'rxjs/operators';
import { LettersOnlyDirective } from '../../../shared/directives';
import { ConfirmDialog } from '../../../shared/confirm-dialog/confirm-dialog';
import { paginate, sortByKey, totalPages, SortDirection } from '../../../shared/list-utils';

interface Tecnico {
  tecnico_id: number;
  usuario_id: number;
  username: string;
  nombre: string;
  apellido: string;
  estado: boolean;
}

type SortKey = 'tecnico_id' | 'apellido';

@Component({
  selector: 'app-tecnicos',
  standalone: true,
  imports: [CommonModule, FormsModule, LettersOnlyDirective, ConfirmDialog],
  templateUrl: './tecnicos.html',
  styleUrl: './tecnicos.scss'
})
export class Tecnicos implements OnInit, OnDestroy {
  tecnicoForm = { username: '', password: '', nombre: '', apellido: '' };
  notification: { type: 'success' | 'error', message: string } | null = null;
  isSaving = false;

  tecnicosList: Tecnico[] = [];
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
  confirmTarget: Tecnico | null = null;

  private readonly search$ = new Subject<string>();
  private searchSub?: Subscription;

  constructor(private http: HttpClient, private cdr: ChangeDetectorRef) {}

  ngOnInit() {
    this.searchSub = this.search$.pipe(debounceTime(300), distinctUntilChanged()).subscribe((term) => {
      this.searchTerm = term;
      this.page = 1;
      this.cdr.detectChanges();
    });
    this.cargarTecnicos();
  }

  ngOnDestroy() {
    this.searchSub?.unsubscribe();
  }

  onSearchChange(term: string) {
    this.search$.next(term);
  }

  cargarTecnicos() {
    this.isLoading = true;
    this.loadError = null;
    this.http.get<any>('https://api.varnetta.com/api/tecnicos').subscribe({
      next: (res) => {
        this.isLoading = false;
        if (res.success) {
          this.tecnicosList = res.tecnicos;
          this.cdr.detectChanges();
        }
      },
      error: () => {
        this.isLoading = false;
        this.loadError = 'No se pudo cargar la lista de técnicos. Verifica tu conexión.';
        this.cdr.detectChanges();
      }
    });
  }

  get filteredList(): Tecnico[] {
    const term = this.searchTerm.trim().toLowerCase();
    if (!term) return this.tecnicosList;
    return this.tecnicosList.filter((t) => `${t.nombre} ${t.apellido} ${t.username}`.toLowerCase().includes(term));
  }

  get sortedList(): Tecnico[] {
    return sortByKey(this.filteredList, this.sortKey, this.sortDir);
  }

  get pagedList(): Tecnico[] {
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

  saveTecnico() {
    this.isSaving = true;
    this.notification = null;

    const request = this.editingId
      ? this.http.put<any>(`https://api.varnetta.com/api/tecnicos/${this.editingId}`, this.tecnicoForm)
      : this.http.post<any>('https://api.varnetta.com/api/tecnicos', this.tecnicoForm);

    request.subscribe({
      next: (response) => {
        this.isSaving = false;
        this.notification = { type: 'success', message: response.message };
        this.cancelEdit();
        this.cargarTecnicos();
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

  editTecnico(t: Tecnico) {
    this.editingId = t.tecnico_id;
    this.tecnicoForm = { username: t.username, password: '', nombre: t.nombre, apellido: t.apellido };
    this.cdr.detectChanges();
  }

  cancelEdit() {
    this.editingId = null;
    this.tecnicoForm = { username: '', password: '', nombre: '', apellido: '' };
    this.cdr.detectChanges();
  }

  requestDelete(t: Tecnico) {
    this.confirmTarget = t;
  }

  cancelDelete() {
    this.confirmTarget = null;
  }

  confirmDelete() {
    const target = this.confirmTarget;
    if (!target) return;
    this.deletingId = target.tecnico_id;
    this.http.delete<any>(`https://api.varnetta.com/api/tecnicos/${target.tecnico_id}`).subscribe({
      next: () => {
        this.deletingId = null;
        this.confirmTarget = null;
        this.notification = { type: 'success', message: 'Técnico eliminado correctamente.' };
        this.cargarTecnicos();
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

  toggleEstado(t: Tecnico) {
    this.togglingId = t.usuario_id;
    this.http.put<any>(`https://api.varnetta.com/api/usuarios/${t.usuario_id}/estado`, {}).subscribe({
      next: () => {
        this.togglingId = null;
        this.notification = { type: 'success', message: `${t.nombre} ${t.apellido} ahora está ${!t.estado ? 'activo' : 'inactivo'}.` };
        this.cargarTecnicos();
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
