"""Hand-written architectural specs for named Harvard buildings — the part no dataset has.

Heights, outlines, roof shapes and roof colours still come from LiDAR / OSM / aerial photos; these entries add what
can't be measured from above: wall material and colour, trim, window type, storeys, cornices, string courses,
quoins, dormers and balustrades. Keys are OSM building names.

win:   sash (Georgian/Federal double-hung, trimmed) | arched (round-headed) | gothic (pointed) | modern | house | church
belt:  0 none, 1 string course above the ground floor, 2 at every floor
"""

BRICK = '#8e4636'      # Harvard's standard water-struck red brick
BRICK_DK = '#7a3a2e'   # darker Richardsonian brick
WHITE = '#efece4'      # painted wood trim
LIMESTONE = '#d6cdb8'
GRANITE = '#a8a59c'
BROWNSTONE = '#7a5446'

SPECS = {
    # ---- Old Yard (18th–19th century)
    'Massachusetts Hall': dict(wall=BRICK, trim=WHITE, win='sash', floors=4, plinth=(GRANITE, 0.6), cornice=0.35, dormers=0,
                               note='1720, oldest building at Harvard; Georgian, gambrel roof with chimneys'),
    'Harvard Hall': dict(wall=BRICK, trim=WHITE, win='sash', floors=3, plinth=(GRANITE, 0.6), cornice=0.45, belt=2,
                         note='1766; brick Georgian with stone string courses and a white cupola'),
    'Hollis Hall': dict(wall=BRICK, trim=WHITE, win='sash', floors=4, plinth=(GRANITE, 0.5), cornice=0.35,
                        note='1763; plain brick Georgian dormitory'),
    'Stoughton Hall': dict(wall=BRICK, trim=WHITE, win='sash', floors=4, plinth=(GRANITE, 0.5), cornice=0.35,
                           note='1805; twin of Hollis'),
    'Holworthy Hall': dict(wall=BRICK, trim=WHITE, win='sash', floors=4, plinth=(GRANITE, 0.6), cornice=0.35,
                           note='1812; plain red brick, white sash, tall chimneys (photo-checked)'),
    'Holden Chapel': dict(wall=BRICK, trim=WHITE, win='church', plinth=(GRANITE, 0.5), cornice=0.5, gable='#6f9fc6',
                          note='1744; brick chapel, tall round-headed windows, blue pediment with the white coat of arms (photo-checked)'),
    'University Hall': dict(wall='#d8d4ca', trim='#e4e1d8', win='sash', floors=3, plinth=('#c6c2b8', 0.9), cornice=0.6, belt=1,
                            balustrade=True, note='1815, Bulfinch; white Chelmsford granite'),
    'Wadsworth House': dict(wall='#d9c27a', trim=WHITE, win='sash_black', floors=2, plinth=(GRANITE, 0.5), cornice=0.25, dormers=3,
                            note='1726; yellow clapboard, gambrel roof — the president’s house for 120 years'),
    'Grays Hall': dict(wall=BRICK, trim=BROWNSTONE, win='sash', floors=5, plinth=(GRANITE, 0.7), cornice=0.5, belt=1,
                       note='1863; brick dormitory with brownstone trim'),
    'Thayer Hall': dict(wall=BRICK, trim=LIMESTONE, win='sash', floors=5, plinth=(GRANITE, 0.9), cornice=0.75, quoins=True,
                        note='1870; brick with granite quoins, lintels and a heavy cornice (photo-checked)'),
    'Weld Hall': dict(wall=BRICK, trim=BROWNSTONE, win='sash', floors=4, plinth=(BROWNSTONE, 0.9), cornice=0.5, belt=2, dormers=4,
                      note='1872; Queen Anne brick with brownstone banding and dormers'),
    'Matthews Hall': dict(wall=BRICK, trim=LIMESTONE, win='gothic', floors=4, plinth=(GRANITE, 0.8), cornice=0.4, belt=2, dormers=5,
                          note='1872; High Victorian Gothic, pointed windows, patterned slate'),
    'Straus Hall': dict(wall=BRICK, trim=WHITE, win='sash', floors=4, plinth=(GRANITE, 0.8), cornice=0.45, dormers=8, balustrade=True,
                        note='1926; neo-Georgian, slate roof crowded with dormers under a white balustrade (photo-checked)'),
    'Lionel Hall': dict(wall=BRICK, trim=WHITE, win='sash', floors=3, plinth=(GRANITE, 0.6), cornice=0.35, dormers=3),
    'Mower Hall': dict(wall=BRICK, trim=WHITE, win='sash', floors=2, plinth=(GRANITE, 0.6), cornice=0.35, dormers=4),
    'Wigglesworth Hall A–D': dict(wall=BRICK, trim=WHITE, win='sash', floors=3, plinth=(GRANITE, 0.5), cornice=0.3, dormers=6),
    'Wigglesworth Hall E–I': dict(wall=BRICK, trim=WHITE, win='sash', floors=3, plinth=(GRANITE, 0.5), cornice=0.3, dormers=6),
    'Wigglesworth Hall J–K': dict(wall=BRICK, trim=WHITE, win='sash', floors=3, plinth=(GRANITE, 0.5), cornice=0.3, dormers=4),
    'Canaday Hall AB': dict(wall='#93503f', trim='#6e3a2e', win='modern', note='1974; modernist brick'),
    'Canaday Hall CD': dict(wall='#93503f', trim='#6e3a2e', win='modern'),
    'Canaday Hall EFG': dict(wall='#93503f', trim='#6e3a2e', win='modern'),
    'Lehman Hall': dict(wall=BRICK, trim=LIMESTONE, win='sash', floors=3, plinth=(LIMESTONE, 0.9), cornice=0.5, quoins=True),
    'Loeb House': dict(wall=BRICK, trim=WHITE, win='sash_green', floors=3, plinth=(GRANITE, 0.7), cornice=0.45, balustrade=True,
                       note='1912; neo-Georgian with green shutters and a white roof balustrade (photo-checked)'),
    # ---- Tercentenary Theatre and around
    'Sever Hall': dict(wall='#9b4632', trim='#7f3a2b', win='sash', floors=3, plinth=('#8a3d2e', 1.0), cornice=0.6, belt=1, dormers=6,
                       note='1880, H. H. Richardson; red brick, moulded-brick ornament, red tile roof with a dormer band (photo-checked)'),
    'Emerson Hall': dict(wall=BRICK, trim=LIMESTONE, win='sash', floors=3, plinth=(LIMESTONE, 1.0), cornice=0.6, belt=1, quoins=True,
                         note='1905; neo-Georgian, philosophy'),
    'Robinson Hall': dict(wall=BRICK, trim=LIMESTONE, win='arched', floors=3, plinth=(LIMESTONE, 1.0), cornice=0.6, belt=1,
                          note='1900, McKim, Mead & White'),
    'Phillips Brooks House': dict(wall=BRICK, trim=WHITE, win='sash', floors=3, plinth=(GRANITE, 0.9), cornice=0.45, belt=1),
    'Boylston Hall': dict(wall=GRANITE, trim='#b7b3aa', win='arched', floors=4, plinth=('#8f8b83', 1.0), cornice=0.5, belt=1,
                          note='1858; rough-faced granite, mansard roof'),
    'Houghton Library': dict(wall=BRICK, trim=WHITE, win='sash', floors=3, plinth=(LIMESTONE, 0.9), cornice=0.5,
                             note='1942; neo-Georgian rare-book library'),
    'Lamont Library': dict(wall=BRICK, trim=LIMESTONE, win='sash', floors=4, plinth=(LIMESTONE, 0.8), cornice=0.4),
    'Widener Library': dict(wall='#a4553e', trim='#e3dccd', win='sash', floors=5, plinth=('#d6cfbf', 2.4), cornice=1.0, belt=1,
                            balustrade=True, note='1915; brick with limestone trim behind the Corinthian portico'),
    'Memorial Church': dict(wall=BRICK, trim=WHITE, win='church', plinth=(GRANITE, 0.8), cornice=0.6,
                            note='1932; brick, tall round-headed windows, brick tower under a white steeple (photo-checked)'),
    # ---- North of the Yard
    'Memorial Hall': dict(wall='#9a4a38', trim='#d0bc96', win='gothic', plinth=(GRANITE, 1.2), cornice=0.6, belt=2,
                          note='1878; High Victorian Gothic in polychrome brick and buff stone'),
    'Memorial Hall Tower': dict(wall='#8b4a3a', trim='#c9b38f', win='gothic', belt=2),
    'Harvard Science Center': dict(wall='#b8b3a9', win='modern', note='1973, Josep Lluís Sert; concrete'),
    'Langdell Hall': dict(wall='#d6cfbf', trim='#e2dccd', win='sash', floors=4, plinth=('#cbc3b2', 1.2), cornice=0.9, belt=1,
                          note='1906; limestone, Ionic colonnade — Harvard Law Library'),
    'Austin Hall': dict(wall='#b0705a', trim='#d2b493', win='arched', floors=3, plinth=('#8c4f3f', 1.2), cornice=0.6, belt=2,
                        note='1883, H. H. Richardson; rosy sandstone with buff/red checkerboard bands, arched entry (photo-checked)'),
    'Littauer Center': dict(wall='#dcd8cf', trim='#e8e5dd', win='sash', floors=3, plinth=('#cfcac0', 1.2), cornice=0.9, belt=1,
                            note='1938; white stone, Ionic portico (photo-checked)'),
    'Adolphus Busch Hall': dict(wall='#ddd0b0', trim='#c4b28c', win='arched', plinth=('#a89878', 1.0), cornice=0.5, belt=1, dormers=4,
                                note='1917; German Romanesque, cream render, red tile roof with dormers, copper-capped clock tower (photo-checked)'),
    'Hemenway Gym': dict(wall=BRICK, trim=LIMESTONE, win='arched', floors=3, plinth=(LIMESTONE, 1.0), cornice=0.5, belt=1),
    'William James Hall': dict(wall='#e3dfd6', win='modern', note='1963, Minoru Yamasaki'),
    'Gund Hall': dict(wall='#aaa59b', win='modern'),
    'Carpenter Center': dict(wall='#cfcac0', win='modern', note='1963, Le Corbusier — his only building in North America'),
    'Harvard Art Museums': dict(wall=BRICK, trim=LIMESTONE, win='sash', floors=3, plinth=(LIMESTONE, 1.0), cornice=0.5),
    'Barker Center': dict(wall=BRICK, trim=LIMESTONE, win='sash', floors=3, plinth=(GRANITE, 0.8), cornice=0.45),
    # ---- The river Houses (1930s neo-Georgian, white wood trim, slate roofs with dormers)
    'Lowell House': dict(wall=BRICK, trim=WHITE, win='sash', floors=4, plinth=(LIMESTONE, 0.9), cornice=0.5, quoins=True, dormers=8,
                         note='1930; neo-Georgian with the blue-domed bell tower'),
    'Eliot House': dict(wall=BRICK, trim=WHITE, win='sash', floors=5, plinth=(LIMESTONE, 0.9), cornice=0.5, dormers=8,
                        note='1931; brick tower with white belfry under a copper-green cupola (photo-checked)'),
    'Dunster House': dict(wall='#9a4a36', trim=WHITE, win='sash', floors=5, plinth=(LIMESTONE, 0.9), cornice=0.5, dormers=6,
                          note='1930; white pediment, brick tower with white belfry and red dome (photo-checked)'),
    'Leverett House': dict(wall=BRICK, trim=WHITE, win='sash', floors=4, plinth=(LIMESTONE, 0.8), cornice=0.45, dormers=6),
    'McKinlock Hall': dict(wall=BRICK, trim=WHITE, win='sash', floors=4, plinth=(LIMESTONE, 0.8), cornice=0.45, dormers=6),
    'Gore Hall': dict(wall=BRICK, trim=WHITE, win='sash', floors=4, plinth=(LIMESTONE, 0.8), cornice=0.45, dormers=6, quoins=True),
    'Standish Hall': dict(wall=BRICK, trim=WHITE, win='sash', floors=4, plinth=(LIMESTONE, 0.8), cornice=0.45, dormers=6),
    'Leverett F Tower': dict(wall='#bfb6a8', win='modern'),
    'Leverett G Tower': dict(wall='#bfb6a8', win='modern'),
    'Mather House': dict(wall='#b6ad9f', win='modern', note='1970; Brutalist concrete'),
    'Mather House Tower': dict(wall='#b6ad9f', win='modern'),
    # ---- Adams House (Gold Coast)
    'Westmorly Court': dict(wall=BRICK, trim=LIMESTONE, win='arched', floors=5, plinth=(LIMESTONE, 1.0), cornice=0.5, belt=1),
    'Apley Court': dict(wall=BRICK, trim=LIMESTONE, win='sash', floors=5, plinth=(LIMESTONE, 0.9), cornice=0.5, belt=1),
    'Claverly Hall': dict(wall=BRICK, trim=BROWNSTONE, win='sash', floors=5, plinth=(BROWNSTONE, 1.0), cornice=0.5, belt=2),
    'Randolph Hall': dict(wall=BRICK, trim=LIMESTONE, win='sash', floors=5, plinth=(LIMESTONE, 0.9), cornice=0.5, dormers=4),
    # ---- Harvard Square
    'Smith Campus Center': dict(wall='#d0c9be', win='modern', note='1966, Sert (as Holyoke Center); renovated 2018'),
    'Harvard Lampoon Building': dict(wall='#c9b79a', trim=BRICK, win='arched', plinth=(BRICK, 1.0), cornice=0.4,
                                     note='1909; the Lampoon castle'),
    # ---- Radcliffe Yard
    'Fay House': dict(wall=BRICK, trim=WHITE, win='sash', floors=3, plinth=(GRANITE, 0.6), cornice=0.4,
                      note='Radcliffe Yard; red brick with a white entrance portico (photo-checked)'),
    'Agassiz House': dict(wall=BRICK, trim=WHITE, win='sash', floors=3, plinth=(GRANITE, 0.7), cornice=0.45),
    'Byerly Hall': dict(wall=BRICK, trim=LIMESTONE, win='sash', floors=4, plinth=(LIMESTONE, 0.8), cornice=0.45),
}

WIN_CODE = {'sash': 1, 'modern': 2, 'house': 3, 'shop': 4, 'church': 5, 'arched': 6, 'gothic': 7, 'sash_green': 8, 'sash_black': 9}
