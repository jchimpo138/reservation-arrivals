import { TestBed } from '@angular/core/testing';
import { InvitePage } from './invite-page';

describe('InvitePage', () => {
  it('starts over when another link is opened in the same tab', () => {
    history.replaceState(null, '', '/invite');
    const reload = vi
      .spyOn(InvitePage.prototype as unknown as { reload(): void }, 'reload')
      .mockImplementation(() => undefined);
    TestBed.createComponent(InvitePage);

    window.dispatchEvent(new Event('hashchange'));
    expect(reload).not.toHaveBeenCalled();

    history.replaceState(null, '', '/invite#another-token');
    window.dispatchEvent(new Event('hashchange'));
    expect(reload).toHaveBeenCalledOnce();

    reload.mockRestore();
    history.replaceState(null, '', '/invite');
  });
});
