// One store screenshot per scene. Moves are "from:to:SAN" tokens played on the local board.
// The opening scene must end on a position that is in src/core/openings.js, or no name shows.
// Avoid castling: the local board moves only the king.

const moves = (s) => s.split(' ').map((t) => t.split(':'));

export const SCENES = [
  {
    name: '1-analysis',
    title: 'Stockfish analysis, right beside the board',
    sub: 'Top engine lines with scores, depth up to 22, win / draw / loss bar — all running locally in your browser.',
    settings: { theme: 'site' },
    moves: moves('e2:e4:e4 e7:e5:e5 g1:f3:Nf3 b8:c6:Nc6 f1:c4:Bc4 f8:c5:Bc5 c2:c3:c3 g8:f6:Nf6 d2:d4:d4 '
      + 'e5:d4:exd4 c3:d4:cxd4 c5:b4:Bb4+ c1:d2:Bd2 b4:d2:Bxd2+ b1:d2:Nbxd2 d7:d5:d5'),
  },
  {
    name: '2-classification',
    title: 'Every move classified',
    sub: 'From Brilliant to Blunder — and a dashed arrow shows the move you should have played.',
    settings: { theme: 'site' },
    moves: moves('e2:e4:e4 e7:e5:e5 f1:c4:Bc4 b8:c6:Nc6 d1:h5:Qh5 g8:f6:Nf6??'),
  },
  {
    name: '3-preview',
    title: 'Hover a line to preview it on the board',
    sub: 'See the position each engine line leads to without touching the game.',
    settings: { theme: 'site' },
    moves: moves('d2:d4:d4 g8:f6:Nf6 c2:c4:c4 e7:e6:e6 b1:c3:Nc3 f8:b4:Bb4 d1:c2:Qc2 d7:d5:d5'),
    hoverMove: 3,
  },
  {
    name: '4-openings',
    title: 'Opening names and book moves',
    sub: 'A built-in ECO opening book names the position and suggests the main continuations.',
    settings: { theme: 'mocha' },
    moves: moves('e2:e4:e4 c7:c6:c6 d2:d4:d4 d7:d5:d5 e4:e5:e5'),
  },
  {
    name: '5-themes',
    title: 'Catppuccin themes and an evaluation chart',
    sub: 'Latte, Frappé, Macchiato, Mocha — or match the site. Export annotated PGN in one click.',
    settings: { theme: 'latte' },
    moves: moves('e2:e4:e4 c7:c5:c5 g1:f3:Nf3 d7:d6:d6 d2:d4:d4 c5:d4:cxd4 f3:d4:Nxd4 g8:f6:Nf6 b1:c3:Nc3 '
      + 'a7:a6:a6 c1:g5:Bg5 e7:e6:e6 f2:f4:f4 d8:b6:Qb6'),
  },
];
