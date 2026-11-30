import { fireEvent, render, screen } from '@testing-library/react';
import OpenBranchLocallyModal from '../OpenBranchLocallyModal';

describe('OpenBranchLocallyModal', () => {
  const writeText = jest.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    writeText.mockClear();
    Object.assign(navigator, { clipboard: { writeText } });
  });

  const renderModal = (onClose = jest.fn()) =>
    render(
      <OpenBranchLocallyModal
        branchName="feature/apex-feat-001-ab12cd"
        title="Add login"
        workItemId={42}
        cloudAgentId="bc-123"
        onClose={onClose}
        data-testid="branch-modal"
      />,
    );

  it('shows the branch and copies the git commands', () => {
    renderModal();
    expect(screen.getByText('feature/apex-feat-001-ab12cd')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('branch-modal-copy-commands'));
    expect(writeText).toHaveBeenCalledWith(
      'git fetch origin feature/apex-feat-001-ab12cd\ngit checkout feature/apex-feat-001-ab12cd',
    );
  });

  it('offers the web link after Open in Cursor is clicked', () => {
    renderModal();
    expect(screen.queryByTestId('branch-modal-web-link')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('branch-modal-open-cursor'));
    expect(screen.getByTestId('branch-modal-web-link')).toBeInTheDocument();
  });

  it('closes from the footer', () => {
    const onClose = jest.fn();
    renderModal(onClose);
    fireEvent.click(screen.getByTestId('branch-modal-footer-close'));
    expect(onClose).toHaveBeenCalled();
  });
});
