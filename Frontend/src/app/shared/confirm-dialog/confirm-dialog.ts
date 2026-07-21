import { Component, EventEmitter, Input, Output } from '@angular/core';
import { CommonModule } from '@angular/common';

@Component({
  selector: 'app-confirm-dialog',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './confirm-dialog.html',
  styleUrl: './confirm-dialog.scss',
})
export class ConfirmDialog {
  @Input() title = '¿Confirmar acción?';
  @Input() message = '';
  @Input() confirmLabel = 'Eliminar';
  @Input() cancelLabel = 'Cancelar';
  @Input() danger = true;
  @Input() busy = false;

  @Output() readonly confirmed = new EventEmitter<void>();
  @Output() readonly cancelled = new EventEmitter<void>();

  onCancel(): void {
    if (this.busy) return;
    this.cancelled.emit();
  }

  onConfirm(): void {
    if (this.busy) return;
    this.confirmed.emit();
  }
}
